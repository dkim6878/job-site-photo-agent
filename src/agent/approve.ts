import { createHash } from 'node:crypto'

import { type APIError, commitTransaction, initTransaction, killTransaction, type PayloadRequest } from 'payload'

import { listFor } from '../collections/IncomingPhotos'
import { MAX_PHOTOS } from '../collections/Sites'
import type { IncomingPhoto, Site } from '../payload-types'
import { oneAtATime } from '../queue'
import { STAGES } from '../stages'
import { isHeic } from './copies'
import type { Flow } from './flow'
import { BadPhoto, fetchOriginal } from './round'
import { canApprove, inWords, lookOf, tagsOf } from './rules'
import { AGENT } from './settings'

// 홈페이지 초안에 넣기: puts photos a person has looked at in 사진 보관함, full size, and at the end of 보이는 사진 in their
// site's latest draft. It never publishes. Once in 사진 보관함, anyone with a photo's address can open it, so everything
// that can be checked is checked before anything is downloaded, and a photo that ends up in no draft is deleted again.

const LOCKED_FOR = 5 * 60_000   // how long Payload keeps an entry for whoever is editing it (its own default)

const idsOf = (list?: Site['shownPhotos'] | null) => (list ?? []).map(photo => (typeof photo === 'string' ? photo : photo.id))

/** `ids` in the order the photos should have on the page. `problems`: why any weren't added, for the staff member to read. */
export const approve = (req: PayloadRequest, ids: string[], flow: Flow): Promise<{ added: number; problems: string[] }> =>
  oneAtATime('approve', async () => {
    const result = { added: 0, problems: [] as string[] }
    const { docs } = await req.payload.find({ collection: 'incoming-photos', where: { id: { in: ids } }, pagination: false, depth: 0 })
    const photos = [...new Set(ids)].flatMap(id => docs.find(d => d.id === id) ?? [])
    for (const site of new Set(photos.map(p => p.site as string | null | undefined)))
      await addToSite(req, flow, site, photos.filter(p => p.site === site), result)
    return result
  })

async function addToSite(req: PayloadRequest, flow: Flow, siteId: string | null | undefined, photos: IncomingPhoto[], result: { added: number; problems: string[] }) {
  const { payload } = req
  const problem = (text: string) => { result.problems.push(text) }
  const latest = () => payload.findByID({ collection: 'sites', id: siteId!, draft: true, depth: 0, disableErrors: true })

  const site = siteId ? await latest() : null
  if (!site) return problem(`현장이 지워져 사진 ${photos.length}장을 넣지 못했습니다.`)
  const called = (photo: IncomingPhoto) => `「${site.name}」 ${inWords(photo) || '사진'}`

  const ready: IncomingPhoto[] = []
  for (const photo of photos) {
    if (photo.list === 'used') problem(`${called(photo)}: 이미 넣은 사진입니다.`)
    else if ((photo.list !== 'check' && photo.list !== 'candidate') || !canApprove(await listFor(payload, siteId, lookOf(photo), Boolean(photo.checkedBy)), AGENT))
      problem(`${called(photo)}: 홈페이지 후보가 아니어서 넣지 않았습니다.`)
    else ready.push(photo)
  }
  if (!ready.length) return
  // Payload doesn't check the limit on a draft, and the site could then not be published.
  const shown = idsOf(site.shownPhotos).length
  if (shown + ready.length > MAX_PHOTOS)
    return problem(`「${site.name}」에는 이미 ${shown}장이 있어 ${Math.max(0, MAX_PHOTOS - shown)}장만 더 넣을 수 있습니다. 고른 ${ready.length}장은 넣지 않았습니다.`)
  const { docs: editing } = await payload.find({
    collection: 'payload-locked-documents', depth: 0, limit: 1,
    where: { and: [{ 'document.relationTo': { equals: 'sites' } }, { 'document.value': { equals: siteId } }, { 'user.value': { not_equals: req.user!.id } }, { updatedAt: { greater_than: new Date(Date.now() - LOCKED_FOR).toISOString() } }] },
  })
  const beingEdited = `「${site.name}」 현장을 다른 직원이 고치고 있어 사진을 넣지 않았습니다. 잠시 뒤 다시 해 주세요.`
  if (editing.length) return problem(beingEdited)

  const uploaded: { photo: IncomingPhoto; id: string }[] = []
  let inARow = 0
  for (const photo of ready) {
    try {
      uploaded.push({ photo, id: await upload(req, flow, site, photo) })
      inARow = 0
    } catch (error) {
      // (isPublic, not the class: 사진 보관함's checks can come from the timer's own copy of the code. See companyFlow.)
      if (error instanceof BadPhoto || (error as APIError).isPublic) { problem(`${called(photo)}: ${(error as Error).message}`); continue }
      payload.logger.error({ err: error, msg: `사진 정리: 들어온 사진 ${photo.id}을(를) 사진 보관함에 넣지 못함` })
      problem(`${called(photo)}: 플로우에서 옮기지 못했습니다. 잠시 뒤 다시 해 주세요.`)
      if (++inARow === 3) { problem('플로우나 서버에 문제가 있는 것 같아 나머지는 넣지 않았습니다.'); break }
    }
  }
  if (!uploaded.length) return

  // The draft and the entries change together or not at all: otherwise a photo already in the draft could be added again.
  try {
    await initTransaction(req)
    const now = idsOf((await latest())?.shownPhotos)   // read again: a colleague may have saved since
    if (now.length + uploaded.length > MAX_PHOTOS) throw new Error('the site filled up meanwhile')
    await payload.update({ collection: 'sites', id: siteId!, draft: true, depth: 0, overrideLock: false, data: { shownPhotos: [...now, ...uploaded.map(u => u.id)] }, req })
    for (const { photo, id } of uploaded)
      await payload.update({ collection: 'incoming-photos', id: photo.id, data: { list: 'used', photo: id }, context: { agent: true }, req })
    await commitTransaction(req)
    result.added += uploaded.length
  } catch (error) {
    await killTransaction(req)
    for (const { id } of uploaded) {
      await payload.delete({ collection: 'media', id, req }).catch(err => payload.logger.error({ err, msg: `사진 정리: 초안에 넣지 못한 사진 ${id}을(를) 사진 보관함에서 지우지 못함` }))
    }
    if ((error as APIError).status === 423) return problem(beingEdited)
    payload.logger.error({ err: error, msg: `사진 정리: 시공 현장 ${siteId}의 초안에 사진을 넣지 못함` })
    problem(`「${site.name}」의 초안을 저장하지 못해 사진 ${uploaded.length}장을 넣지 않았습니다. 잠시 뒤 다시 해 주세요.`)
  }
}

async function upload(req: PayloadRequest, flow: Flow, site: Site, photo: IncomingPhoto): Promise<string> {
  const data = await fetchOriginal(flow, photo)
  const { area, stage } = tagsOf(lookOf(photo))
  // 플로우's own file name could hold a customer's name, and this one is part of a public address. The ending only tells
  // an iPhone photo apart, which is turned into JPEG first (collections/Media.ts); every upload is then saved as WebP.
  const name = `flow-${createHash('sha256').update(data).digest('hex').slice(0, 12)}.${isHeic(data) ? 'heic' : 'jpg'}`
  const created = await req.payload.create({
    collection: 'media', depth: 0, req,
    data: { alt: `${site.name} ${STAGES.find(([value]) => value === stage)?.[1] ?? area}`, area: area as never, stage, folder: await folder(req, ['시공 현장', `${site.name} · ${site.slug}`, area]) },
    file: { data, name, mimetype: isHeic(data) ? 'image/heic' : 'image/jpeg', size: data.length },
  })
  return created.id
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
