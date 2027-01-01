import { createHash } from 'node:crypto'

import { type APIError, commitTransaction, initTransaction, killTransaction, type Payload, type PayloadRequest } from 'payload'

import { listFor } from '../collections/IncomingPhotos'
import { MAX_PHOTOS } from '../collections/Sites'
import type { IncomingPhoto, Media, Site } from '../payload-types'
import { oneAtATime, photoTurn } from '../queue'
import { STAGES } from '../stages'
import { isHeic, smallCopy } from './copies'
import { isEdited } from './edits'
import type { Flow } from './flow'
import { BadPhoto, fetchOriginal } from './round'
import { canApprove, editsOf, inWords, lookOf, tagsOf } from './rules'
import { AGENT } from './settings'

// 홈페이지 초안에 넣기: puts photos a person has looked at in 사진 보관함, full size, and at the end of 보이는 사진 in their
// site's latest draft. It never publishes. Once in 사진 보관함, anyone with a photo's address can open it, so everything
// that can be checked is checked before anything is downloaded, and a photo that ends up in no draft is deleted again.
// shortcut: not if the server stops in between; it then stays in 사진 보관함, unused. Note uploads before making them if that happens.

const LOCKED_FOR = 5 * 60_000   // how long Payload keeps an entry for whoever is editing it (its own default)
const WORK_FOR = 200_000        // the web server gives up on an answer after five minutes: past this, no other photo is begun
const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex')

const idsOf = (list?: Site['shownPhotos'] | null) => (list ?? []).map(photo => (typeof photo === 'string' ? photo : photo.id))

type Result = { added: number; sites: string[]; problems: string[] }
/** `failed`: how many photos in a row couldn't be moved. */
type Run = { until: number; failed: number }

/** `ids` in the order the photos should have on the page. `sites`: those that got any. `problems`: why any weren't added,
 *  for the staff member to read. */
export function approve(req: PayloadRequest, ids: string[], flow: Flow, workFor = WORK_FOR): Promise<Result> {
  const run: Run = { until: Date.now() + workFor, failed: 0 }   // waiting behind a colleague's photos counts too
  return oneAtATime('approve', async () => {
    const result: Result = { added: 0, sites: [], problems: [] }
    const { docs } = await req.payload.find({ collection: 'incoming-photos', where: { id: { in: ids } }, pagination: false, depth: 0 })
    const photos = [...new Set(ids)].flatMap(id => docs.find(d => d.id === id) ?? [])
    for (const site of new Set(photos.map(p => p.site as string | null | undefined)))
      await addToSite(req, flow, site, photos.filter(p => p.site === site), run, result)
    return result
  })
}

async function addToSite(req: PayloadRequest, flow: Flow, siteId: string | null | undefined, photos: IncomingPhoto[], run: Run, result: Result) {
  if (run.failed === 3) return   // already said
  const { payload } = req
  const problem = (text: string) => { result.problems.push(text) }
  const latest = () => payload.findByID({ collection: 'sites', id: siteId!, draft: true, depth: 0, disableErrors: true, req })

  const site = siteId ? await latest() : null
  if (!site) return problem(`현장이 지워져 사진 ${photos.length}장을 넣지 못했습니다.`)
  const called = (photo: IncomingPhoto) => `「${nameOf(site)}」 ${inWords(photo) || '사진'}`

  const fits = async (photo: IncomingPhoto) => canApprove(photo, AGENT) && canApprove(await listFor(payload, siteId, lookOf(photo), Boolean(photo.checkedBy)), AGENT)
  const ready: IncomingPhoto[] = []
  for (const photo of photos) {
    if (photo.list === 'used') problem(`${called(photo)}: 이미 넣은 사진입니다.`)
    else if (!await fits(photo)) problem(`${called(photo)}: ${NO_CANDIDATE}`)
    else ready.push(photo)
  }
  if (!ready.length) return
  // Payload doesn't check the limit on a draft, and the site could then not be published.
  const shown = idsOf(site.shownPhotos).length
  if (shown + ready.length > MAX_PHOTOS)
    return problem(`「${nameOf(site)}」에는 이미 ${shown}장이 있어 ${Math.max(0, MAX_PHOTOS - shown)}장만 더 넣을 수 있습니다. 고른 ${ready.length}장은 넣지 않았습니다.`)
  const { docs: editing } = await payload.find({
    collection: 'payload-locked-documents', depth: 0, limit: 1,
    where: { and: [{ 'document.relationTo': { equals: 'sites' } }, { 'document.value': { equals: siteId } }, { 'user.value': { not_equals: req.user!.id } }, { updatedAt: { greater_than: new Date(Date.now() - LOCKED_FOR).toISOString() } }] },
  })
  const beingEdited = `「${nameOf(site)}」 현장을 다른 직원이 고치고 있어 사진을 넣지 않았습니다. 잠시 뒤 다시 해 주세요.`
  if (editing.length) return problem(beingEdited)

  const uploaded: { photo: IncomingPhoto; id: string; name: string }[] = []
  for (const [i, photo] of ready.entries()) {
    if (Date.now() > run.until) { problem(`시간이 오래 걸려 「${nameOf(site)}」 사진 ${ready.length - i}장은 넣지 않았습니다. 다시 골라 넣어 주세요.`); break }
    try {
      const { id, filename } = await upload(req, flow, site, photo)
      uploaded.push({ photo, id, name: filename! })
      run.failed = 0
    } catch (error) {
      // (isPublic, not the class: 사진 보관함's checks can come from the timer's own copy of the code. See companyFlow.)
      if (error instanceof BadPhoto || (error as APIError).isPublic) { problem(`${called(photo)}: ${(error as Error).message}`); continue }
      payload.logger.error({ err: error, msg: `사진 정리: 들어온 사진 ${photo.id}을(를) 사진 보관함에 넣지 못함` })
      problem(`${called(photo)}: 플로우에서 옮기지 못했습니다. 잠시 뒤 다시 해 주세요.`)
      if (++run.failed === 3) { problem('플로우나 서버에 문제가 있는 것 같아 나머지는 넣지 않았습니다.'); break }
    }
  }

  const remove = ({ id, name }: (typeof uploaded)[number]) => payload.delete({ collection: 'media', id, req }).catch(err => {
    payload.logger.error({ err, msg: `사진 정리: 초안에 넣지 못한 사진 ${id}을(를) 사진 보관함에서 지우지 못함` })
    problem(`넣지 않은 사진 「${name}」을(를) 사진 보관함에서 지우지 못했습니다. 사진 보관함에서 직접 지워 주세요.`)
  })
  if (!uploaded.length) return

  let going = uploaded   // those that go in
  const failed = async (error: unknown, stranded: typeof uploaded) => {
    for (const one of stranded) await remove(one)
    if ((error as APIError).status === 423) return problem(beingEdited)
    payload.logger.error({ err: error, msg: `사진 정리: 시공 현장 ${siteId}의 초안에 사진을 넣지 못함` })
    problem(`「${nameOf(site)}」의 초안을 저장하지 못해 사진 ${going.length}장을 넣지 않았습니다. 잠시 뒤 다시 해 주세요.`)
  }
  try {
    await photoTurn(async () => {
      const changed = await changedSince(payload, uploaded.map(u => u.photo))   // again: moving the others took a while
      const still: typeof uploaded = []
      for (const one of uploaded) {
        if (changed.includes(one.photo)) problem(`${called(one.photo)}: ${CHANGED}`)
        else if (!await fits(one.photo)) problem(`${called(one.photo)}: ${NO_CANDIDATE}`)   // the site isn't marked as done any more
        else still.push(one)
      }
      going = still
      if (!going.length) return
      // The draft and the entries change together or not at all: otherwise a photo already in the draft could be added again.
      await initTransaction(req)
      const now = idsOf((await latest())?.shownPhotos)   // read again: a colleague may have saved since
      if (now.length + going.length > MAX_PHOTOS) throw new Error('the site filled up meanwhile')
      await payload.update({ collection: 'sites', id: siteId!, draft: true, depth: 0, overrideLock: false, data: { shownPhotos: [...now, ...going.map(u => u.id)] }, req })
      for (const { photo, id } of going)
        await payload.update({ collection: 'incoming-photos', id: photo.id, data: { list: 'used', photo: id }, context: { agent: true }, req })
      await commitTransaction(req)
    })
  } catch (error) {
    await killTransaction(req)
    return failed(error, uploaded)
  }
  for (const one of uploaded) if (!going.includes(one)) await remove(one)
  if (!going.length) return
  // Payload says nothing when that last step fails, so look. If looking fails too, nothing is deleted (it may well be in
  // the draft): the error goes on to the screen, which then says to check.
  const { totalDocs: saved } = await payload.count({ collection: 'incoming-photos', where: { photo: { in: going.map(u => u.id) } } })
  if (saved !== going.length) return failed(new Error('the database did not keep it'), going)
  result.added += going.length
  result.sites.push(siteId!)
}

const nameOf = (site: Site) => site.name || '이름 없는 현장'   // a draft can be without one

const CHANGED = '그 사이 다른 직원이 고쳐서 넣지 않았습니다.', NO_CANDIDATE = '홈페이지 후보가 아니어서 넣지 않았습니다.'
/** Those a colleague has corrected, marked 안 씀 or moved to another site since they were read. */
async function changedSince(payload: Payload, photos: IncomingPhoto[]): Promise<IncomingPhoto[]> {
  const { docs } = await payload.find({ collection: 'incoming-photos', where: { id: { in: photos.map(p => p.id) } }, pagination: false, depth: 0, select: { updatedAt: true } })
  return photos.filter(p => docs.find(d => d.id === p.id)?.updatedAt !== p.updatedAt)
}

async function upload(req: PayloadRequest, flow: Flow, site: Site, photo: IncomingPhoto): Promise<Media> {
  const original = await fetchOriginal(flow, photo), hash = sha256(original), edits = editsOf(photo)
  if (hash !== photo.hash) throw new BadPhoto('확인한 사진과 같은 파일인지 알 수 없음')   // changed in 플로우, or never opened
  // Blurred and straightened just as staff saw it, as large as 사진 보관함 keeps photos.
  const data = isEdited(edits) ? await smallCopy(original, 3840, edits, 95) : original
  if ((await changedSince(req.payload, [photo])).length) throw new BadPhoto(CHANGED)   // now: from the next step on, anyone with its address can open it
  const { area, stage } = tagsOf(lookOf(photo))
  // 플로우's own file name could hold a customer's name, and this one is part of a public address. The ending only tells
  // an iPhone photo apart, which is turned into JPEG first (collections/Media.ts); every upload is then saved as WebP.
  const [ending, mimetype] = isEdited(edits) ? ['webp', 'image/webp'] : isHeic(data) ? ['heic', 'image/heic'] : ['jpg', 'image/jpeg']
  return req.payload.create({
    collection: 'media', depth: 0, req,
    data: { alt: `${nameOf(site)} ${STAGES.find(([value]) => value === stage)?.[1] ?? area}`, area: area as never, stage, folder: await folder(req, ['시공 현장', [nameOf(site), site.slug].filter(Boolean).join(' · '), area]) },
    file: { data, name: `flow-${hash.slice(0, 12)}.${ending}`, mimetype, size: data.length },
  })
}

/** The 사진 보관함 folder at this path, made if it isn't there (the same folders as scripts/add-site-photos.ts makes). */
async function folder({ payload }: PayloadRequest, names: string[]): Promise<string | null> {
  let parent: string | null = null
  for (const name of names) {
    const { docs }: { docs: { id: string }[] } = await payload.find({
      collection: 'payload-folders', depth: 0, limit: 1,
      where: { and: [{ name: { equals: name } }, { folder: parent ? { equals: parent } : { exists: false } }] },
    })
    const made: { id: string } = docs[0] ?? await payload.create({ collection: 'payload-folders', depth: 0, data: { name, folder: parent, folderType: ['media'] } })
    parent = made.id
  }
  return parent
}
