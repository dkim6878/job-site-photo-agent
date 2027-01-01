import { createHash } from 'node:crypto'

import type { Payload } from 'payload'

import { listFor } from '../collections/IncomingPhotos'
import type { FlowProject, IncomingPhoto } from '../payload-types'
import { photoTurn } from '../queue'
import { saveCopy, smallCopy } from './copies'
import { tiltOf } from './edits'
import { FlowError, type Flow, type FlowPost } from './flow'
import { type Asker, CLOSER, type Finder, isPhotoError } from './look'
import { afterBlurring, answersOf, couldBeUsed } from './rules'
import { AGENT } from './settings'

// One round of the photo agent: find new photos in 플로우, keep a private copy, ask the AI, sort. It can stop anywhere
// and the next round carries on: a photo is noted (as `waiting`) before anything is done with it.
// Nothing here logs a project's title or a file's name: they hold customers' names.

const PER_DAY = 2000
export const MOST_TRIES = 5   // one put back in the queue with this many has a single try left
const WORK_FOR = 8 * 60_000   // then the round ends, so new photos, the e-mails and the day's limit don't wait behind a long queue
const DAY = 24 * 3600_000
const byProgram = { context: { agent: true }, depth: 0 } as const

type Using = { flow: Flow; ask: Asker; find: Finder; full: boolean; now?: Date; workFor?: number }

/** Something wrong with this one photo, however well 플로우 and the AI are working. The message is what staff read. */
export class BadPhoto extends Error {}

const isFlow = (error: unknown, ...kinds: FlowError['kind'][]) => error instanceof FlowError && kinds.includes(error.kind)

/** `full` reads every post and comment again, for photos added to old posts, and refreshes the list of projects.
 *  `ok` is false if any connected project, or 플로우 or the AI as a whole, couldn't be read. */
export async function runRound(payload: Payload, { flow, ask, find, full, now = new Date(), workFor = WORK_FOR }: Using): Promise<{ added: number; sorted: number; ok: boolean }> {
  const result = { added: 0, sorted: 0, ok: true }
  const remember = (data: { lastFullAt?: string; lastRoundAt?: string }) => payload.updateGlobal({ slug: 'agent-state', data })
  const unreadable = (error: unknown, what: string) => {
    if (isFlow(error, 'busy', 'refused', 'down')) throw error
    result.ok = false
    payload.logger.error({ err: error, msg: `사진 정리: ${what}을 읽지 못함` })
  }
  try {
    if (full) await refreshProjects(payload, flow).catch(error => unreadable(error, '플로우 프로젝트 목록'))
    const { docs: projects } = await payload.find({ collection: 'flow-projects', where: { site: { exists: true } }, pagination: false, depth: 0 })
    for (const project of projects.sort((a, b) => Number(!!a.listedAt) - Number(!!b.listedAt))) {   // newly connected ones first
      try {
        await notePhotos(payload, flow, project, full, now, result)
      } catch (error) {
        unreadable(error, `플로우 프로젝트 ${project.projectId}번`)
      }
    }
    // Photos that couldn't be opened get one more try each night for a month: 플로우 may have had a bad week.
    if (full) {
      const { errors } = await photoTurn(() => payload.update({
        collection: 'incoming-photos', data: { list: 'waiting', reason: null, tries: MOST_TRIES }, ...byProgram,
        where: { and: [{ list: { equals: 'check' } }, { hash: { exists: false } }, { createdAt: { greater_than: new Date(now.getTime() - 30 * DAY).toISOString() } }] },
      }))
      if (errors.length) throw new Error(`${errors.length} unopened photos could not be put back in the queue`)
    }
    if (full && result.ok) await remember({ lastFullAt: now.toISOString() })   // otherwise it is tried again (due in timer.ts)
    await lookAtWaiting(payload, flow, ask, find, now, workFor, result)
  } catch (error) {
    result.ok = false
    payload.logger.error({ err: error, msg: '사진 정리를 끝내지 못함(다음 차례에 다시 시도)' })
  }
  if (result.ok) await remember({ lastRoundAt: now.toISOString() })
  return result
}

/** 플로우's documentation doesn't say which way its list runs, so this looks. Posts all of the same time don't tell. */
const newestFirst = (posts: FlowPost[]) => posts.length > 1 && posts[0].at > posts[posts.length - 1].at && posts.every(({ at }, i) => !i || at <= posts[i - 1].at)

/** A project's posts, page by page until there are enough. */
async function postsOf(flow: Flow, projectId: string, enough: (all: FlowPost[], page: FlowPost[]) => boolean): Promise<FlowPost[]> {
  const all: FlowPost[] = []
  for (let cursor: number | null = 0; cursor !== null;) {
    const page = await flow.posts(projectId, cursor)
    all.push(...page.posts)
    cursor = enough(all, page.posts) ? null : page.next
  }
  return all
}
const newest = (posts: FlowPost[]) => posts.reduce<Date | null>((last, { at }) => (last && last >= at ? last : at), null)

/** The projects this 플로우 account is in, and when the unconnected ones last had a post, for the connecting screen. */
async function refreshProjects(payload: Payload, flow: Flow) {
  const { docs } = await payload.find({ collection: 'flow-projects', pagination: false, depth: 0 })
  let unread: unknown
  for (const { projectId, title } of await flow.projects()) {
    const known = docs.find(p => p.projectId === projectId)
    let lastPostAt = known?.lastPostAt
    if (!known?.site && !known?.ignored) {
      const posts = await postsOf(flow, projectId, newestFirst).catch(error => {
        if (isFlow(error, 'shape')) unread = error   // the others are still listed
        else if (!isFlow(error, 'gone')) throw error
        return []
      })
      lastPostAt = newest(posts)?.toISOString() ?? lastPostAt
    }
    if (!known) await payload.create({ collection: 'flow-projects', data: { projectId, title, lastPostAt }, ...byProgram })
    else if (known.title !== title || known.lastPostAt !== lastPostAt) await photoTurn(() => payload.update({ collection: 'flow-projects', id: known.id, data: { title, lastPostAt }, ...byProgram }))
  }
  if (unread) throw unread
}

/** Notes every photo of a project that isn't noted yet. A project just connected is read whole, and what was posted
 *  before that counts as old. */
async function notePhotos(payload: Payload, flow: Flow, project: FlowProject, full: boolean, now: Date, result: { added: number }) {
  const { projectId, listedAt, connectedAt } = project
  const whole = full || !listedAt
  const since = whole || !project.lastPostAt ? null : new Date(project.lastPostAt)
  const posts = await postsOf(flow, projectId, (all, page) => Boolean(since) && newestFirst(all) && !page.some(p => p.at > since!))

  // Staff can disconnect the project or connect it to another site while this reads it: the rest is then left for the
  // next round. Asked in the turn that writes, so those noted before they do move with the project.
  const asItWas = async () => {
    const { site, listedAt: listed } = await payload.findByID({ collection: 'flow-projects', id: project.id, depth: 0 })
    return site === project.site && listed === listedAt
  }

  let unread: unknown
  for (const post of posts.filter(p => !since || p.at >= since).sort((a, b) => a.at.getTime() - b.at.getTime())) {
    try {
      const found = await flow.photos(post.postId, whole)
      const noted = await photoTurn(async () => {
        const { docs } = await payload.find({
          collection: 'incoming-photos', where: { attachId: { in: found.map(p => p.attachId) } }, pagination: false, depth: 0, select: { attachId: true },
        })
        const known = new Set(docs.map(d => d.attachId))
        const fresh = found.filter(p => !known.has(p.attachId))
        if (fresh.length && !await asItWas()) return false
        for (const { attachId, at } of fresh) {
          const old = !listedAt && !(connectedAt && at.getTime() + 1000 > Date.parse(connectedAt))   // 플로우's times are cut to the second
          await payload.create({
            collection: 'incoming-photos', ...byProgram,
            data: { attachId, postId: post.postId, projectId, site: project.site, postedAt: at.toISOString(), list: old ? 'old' : 'waiting' },
          })
          if (!old) result.added++
        }
        return true
      })
      if (!noted) break
    } catch (error) {
      if (isFlow(error, 'gone')) continue          // deleted since the list was read
      if (!isFlow(error, 'shape')) throw error
      unread = error                               // the other posts are still read; this one is tried again next round
    }
  }
  if (unread) throw unread
  const lastPostAt = newest(posts)?.toISOString() ?? project.lastPostAt
  if (!listedAt || lastPostAt !== project.lastPostAt) await photoTurn(async () => {
    if (await asItWas()) await payload.update({ collection: 'flow-projects', id: project.id, data: { lastPostAt, listedAt: listedAt ?? now.toISOString() }, ...byProgram })
  })
}

/** One photo at a time (the server is small), first in, first looked at. */
async function lookAtWaiting(payload: Payload, flow: Flow, ask: Asker, find: Finder, now: Date, workFor: number, result: { sorted: number; ok: boolean }) {
  const midnight = new Date(`${new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10)}T00:00:00+09:00`)
  const { totalDocs: today } = await payload.count({ collection: 'incoming-photos', where: { lookedAt: { greater_than_equal: midnight.toISOString() } } })
  if (today >= PER_DAY) return
  const { docs } = await payload.find({ collection: 'incoming-photos', where: { list: { equals: 'waiting' } }, sort: 'updatedAt', limit: PER_DAY - today, depth: 0 })

  const change = (photo: IncomingPhoto, data: Partial<IncomingPhoto>) => photoTurn(() => payload.update({ collection: 'incoming-photos', id: photo.id, data, ...byProgram }))
  const countAgainst = async (photo: IncomingPhoto, reason: string) => {
    const tries = (photo.tries ?? 0) + 1
    await change(photo, { tries, ...(tries >= MOST_TRIES && { list: 'check' as const, reason }) })
  }

  // A link that always fails looks just like an outage. It only counts against the photo if 플로우 (or the AI, if that is
  // what failed) managed another one in the same round; and after three failures in a row the round stops, with those
  // three sent to the back of the queue.
  const worked = { flow: false, ai: false }, until = Date.now() + workFor
  let inARow = 0
  const failures: { photo: IncomingPhoto; error: unknown }[] = []
  for (const photo of docs) {
    if (Date.now() > until) break
    try {
      if (await lookAt(payload, flow, ask, find, now, photo)) worked.ai = true
      worked.flow = true
      result.sorted++
      inARow = 0
    } catch (error) {
      if (error instanceof BadPhoto) { await countAgainst(photo, error.message); continue }
      failures.push({ photo, error })
      if (++inARow === 3 || isFlow(error, 'busy')) break
    }
  }
  for (const { photo, error } of failures) {
    payload.logger.error({ err: error, msg: `사진 정리: 들어온 사진 ${photo.id}을(를) 살펴보지 못함` })
    const others = error instanceof FlowError ? worked.flow : worked.ai
    // On quiet days there is no other: a file 플로우 has refused for three days is given up as well.
    const hopeless = error instanceof FlowError && now.getTime() - Date.parse(photo.createdAt) > 3 * DAY
    // One that had been given up fails its extra try: nothing new, and no sign of an outage.
    const again = error instanceof FlowError && error.kind !== 'busy' && (photo.tries ?? 0) >= MOST_TRIES
    if ((others || hopeless || again) && !isFlow(error, 'busy')) await countAgainst(photo, '여러 번 해 봐도 살펴보지 못함')
    else await change(photo, { tries: photo.tries })   // changes nothing but its place in the queue
    if (!others && !again) result.ok = false
  }
}

/** True if the AI was asked. */
async function lookAt(payload: Payload, flow: Flow, ask: Asker, find: Finder, now: Date, photo: IncomingPhoto): Promise<boolean> {
  /** Staff can move its project to another site at any time, so the site is read in the turn that uses it. */
  const change = (data: (site: IncomingPhoto['site']) => Promise<Partial<IncomingPhoto>> | Partial<IncomingPhoto>) => photoTurn(async () => {
    const { site } = await payload.findByID({ collection: 'incoming-photos', id: photo.id, depth: 0, select: { site: true } })
    return payload.update({ collection: 'incoming-photos', id: photo.id, data: await data(site), ...byProgram })
  })
  const original = await fetchOriginal(flow, photo)
  const hash = createHash('sha256').update(original).digest('hex')
  /** Whether the site has the same picture already. One that isn't sorted itself can't stand for this one. */
  const repeats = async (site: IncomingPhoto['site']) => Boolean(site && (await payload.count({
    collection: 'incoming-photos', where: { and: [{ hash: { equals: hash } }, { site: { equals: site } }, { id: { not_equals: photo.id } }, { list: { not_in: ['waiting', 'same'] } }] },
  })).totalDocs)
  const { list } = await change(async site => (await repeats(site) ? { list: 'same', hash } : {}))
  if (list === 'same') return false
  const copy = await smallCopy(original).catch(() => { throw new BadPhoto('너무 크거나 손상되어 열 수 없는 사진') })
  await saveCopy(photo.id, copy)
  await change(() => ({ hash }))   // now, not with the answers: without it a photo the AI refuses could never be approved (approve.ts)
  const refused = (error: unknown) => { throw isPhotoError(error) ? new BadPhoto('AI가 받지 않은 사진') : error }
  const { look } = await ask(copy).catch(refused)
  // One that could be used is looked at again, larger, for what has to be blurred. If that gets no answer, a person looks
  // at the photo, and what the first look saw still counts against it.
  const wanted = Boolean(look && couldBeUsed(look))
  const { blurs } = wanted ? await find(await smallCopy(original, CLOSER)).catch(refused) : { blurs: [] }
  const seen = look && blurs && afterBlurring(look, blurs)
  await change(async site => ({
    ...(seen ? answersOf(seen, AGENT) : { warnings: look?.warnings ?? [] }), firstAnswer: look, lookedAt: now.toISOString(),
    blurs: blurs ?? [], tilt: wanted ? await tiltOf(copy) : 0,
    ...(await repeats(site) ? { list: 'same' } : await listFor(payload, site, seen, false)),
  }))
  return true
}

/** The full-size photo from 플로우. Its address is read again from its post each time, because addresses may expire. */
export async function fetchOriginal(flow: Flow, photo: Pick<IncomingPhoto, 'postId' | 'attachId'>, again = true): Promise<Buffer> {
  const { postId, attachId } = photo
  try {
    const find = async (withComments: boolean) => (await flow.photos(postId, withComments)).find(p => p.attachId === attachId)
    const found = await find(false) ?? await find(true)
    if (!found) throw new BadPhoto('플로우에서 지워진 사진')
    return await flow.download(found.url)
  } catch (error) {
    if (again && isFlow(error, 'refused')) return fetchOriginal(flow, photo, false)   // someone else reading the post may have ended this address
    if (isFlow(error, 'gone')) throw new BadPhoto('플로우에서 지워진 사진')
    if (isFlow(error, 'big')) throw new BadPhoto('40MB가 넘는 사진')
    throw error
  }
}
