import { createHash } from 'node:crypto'
import type { Payload } from 'payload'

import { listFor } from '../collections/IncomingPhotos'
import type { FlowProject, IncomingPhoto } from '../payload-types'
import { saveCopy, smallCopy } from './copies'
import { FlowError, type Flow, type FlowPost } from './flow'
import { isPhotoError, type Asker } from './look'
import { answersOf } from './rules'
import { AGENT } from './settings'

// One round of the photo agent: find new photos in 플로우, keep a private copy, ask the AI, sort. It can stop anywhere
// and the next round carries on: a photo is noted (as `waiting`) before anything is done with it.
// Nothing here logs a project's title or a file's name: they hold customers' names.

const PER_DAY = 2000
const MOST_TRIES = 5
const byProgram = { context: { agent: true }, depth: 0 } as const

type Using = { flow: Flow; ask: Asker; full: boolean; now?: Date }

/** Something wrong with this one photo, however well 플로우 and the AI are working. The message is what staff read. */
export class BadPhoto extends Error {}

const isFlow = (error: unknown, ...kinds: FlowError['kind'][]) => error instanceof FlowError && kinds.includes(error.kind)

/** `full` reads every post and comment again, for photos added to old posts, and refreshes the list of projects.
 *  `ok` is false if any connected project, or 플로우 or the AI as a whole, couldn't be read. */
export async function runRound(payload: Payload, { flow, ask, full, now = new Date() }: Using): Promise<{ added: number; sorted: number; ok: boolean }> {
  const result = { added: 0, sorted: 0, ok: true }
  const remember = (data: { lastFullAt?: string; lastRoundAt?: string }) => payload.updateGlobal({ slug: 'agent-state', data })
  try {
    if (full) await refreshProjects(payload, flow)
    const { docs: projects } = await payload.find({ collection: 'flow-projects', where: { site: { exists: true } }, pagination: false, depth: 0 })
    for (const project of projects.sort((a, b) => Number(!!a.listedAt) - Number(!!b.listedAt))) {   // newly connected ones first
      try {
        await notePhotos(payload, flow, project, full, now, result)
      } catch (error) {
        if (isFlow(error, 'busy', 'refused', 'down')) throw error
        result.ok = false
        payload.logger.error({ err: error, msg: `사진 정리: 플로우 프로젝트 ${project.projectId}번을 읽지 못함` })
      }
    }
    if (full) await remember({ lastFullAt: now.toISOString() })
    await lookAtWaiting(payload, flow, ask, now, result)
  } catch (error) {
    result.ok = false
    payload.logger.error({ err: error, msg: '사진 정리를 끝내지 못함(다음 차례에 다시 시도)' })
  }
  if (result.ok) await remember({ lastRoundAt: now.toISOString() })
  return result
}

const newest = (posts: FlowPost[]) => posts.reduce<Date | null>((last, { at }) => (last && last >= at ? last : at), null)

/** The projects this 플로우 account is in, and when the unconnected ones last had a post, for the connecting screen. */
async function refreshProjects(payload: Payload, flow: Flow) {
  const { docs } = await payload.find({ collection: 'flow-projects', pagination: false, depth: 0 })
  for (const { projectId, title } of await flow.projects()) {
    const known = docs.find(p => p.projectId === projectId)
    let lastPostAt = known?.lastPostAt
    if (!known?.site && !known?.ignored) {
      const last = newest((await flow.posts(projectId).catch(error => { if (isFlow(error, 'gone', 'shape')) return { posts: [] }; throw error })).posts)
      lastPostAt = last?.toISOString() ?? lastPostAt
    }
    if (!known) await payload.create({ collection: 'flow-projects', data: { projectId, title, lastPostAt }, ...byProgram })
    else if (known.title !== title || known.lastPostAt !== lastPostAt) await payload.update({ collection: 'flow-projects', id: known.id, data: { title, lastPostAt }, ...byProgram })
  }
}

/** Notes every photo of a project that isn't noted yet. A project just connected is read whole, and what was posted
 *  before that counts as old. */
async function notePhotos(payload: Payload, flow: Flow, project: FlowProject, full: boolean, now: Date, result: { added: number }) {
  const { projectId, listedAt, connectedAt } = project
  const whole = full || !listedAt
  const since = whole || !project.lastPostAt ? null : new Date(project.lastPostAt)
  const posts: FlowPost[] = []
  for (let cursor: number | null = 0; cursor !== null;) {
    const page = await flow.posts(projectId, cursor)
    posts.push(...page.posts)
    cursor = since && !page.posts.some(p => p.at > since) ? null : page.next
  }

  let unread: unknown
  for (const post of posts.filter(p => !since || p.at >= since).sort((a, b) => a.at.getTime() - b.at.getTime())) {
    try {
      const found = await flow.photos(post.postId, whole)
      const { docs } = await payload.find({
        collection: 'incoming-photos', where: { attachId: { in: found.map(p => p.attachId) } }, pagination: false, depth: 0, select: { attachId: true },
      })
      const known = new Set(docs.map(d => d.attachId))
      for (const { attachId, at } of found.filter(p => !known.has(p.attachId))) {
        const old = !listedAt && !(connectedAt && at > new Date(connectedAt))
        await payload.create({
          collection: 'incoming-photos', ...byProgram,
          data: { attachId, postId: post.postId, projectId, site: project.site, postedAt: at.toISOString(), list: old ? 'old' : 'waiting' },
        })
        if (!old) result.added++
      }
    } catch (error) {
      if (isFlow(error, 'gone')) continue          // deleted since the list was read
      if (!isFlow(error, 'shape')) throw error
      unread = error                               // the other posts are still read; this one is tried again next round
    }
  }
  if (unread) throw unread
  const lastPostAt = newest(posts)?.toISOString() ?? project.lastPostAt
  if (!listedAt || lastPostAt !== project.lastPostAt)
    await payload.update({ collection: 'flow-projects', id: project.id, data: { lastPostAt, listedAt: listedAt ?? now.toISOString() }, ...byProgram })
}

/** One photo at a time (the server is small), first in, first looked at. */
async function lookAtWaiting(payload: Payload, flow: Flow, ask: Asker, now: Date, result: { sorted: number; ok: boolean }) {
  const midnight = new Date(`${new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10)}T00:00:00+09:00`)
  const { totalDocs: today } = await payload.count({ collection: 'incoming-photos', where: { lookedAt: { greater_than_equal: midnight.toISOString() } } })
  if (today >= PER_DAY) return
  const { docs } = await payload.find({ collection: 'incoming-photos', where: { list: { equals: 'waiting' } }, sort: 'updatedAt', limit: PER_DAY - today, depth: 0 })

  const change = (photo: IncomingPhoto, data: Partial<IncomingPhoto>) => payload.update({ collection: 'incoming-photos', id: photo.id, data, ...byProgram })
  const countAgainst = async (photo: IncomingPhoto, reason: string) => {
    const tries = (photo.tries ?? 0) + 1
    await change(photo, { tries, ...(tries >= MOST_TRIES && { list: 'check' as const, reason }) })
  }

  // A link that always fails looks just like an outage. It only counts against the photo if another one worked in the
  // same round; and after three failures in a row the round stops, with those three sent to the back of the queue.
  let worked = false, inARow = 0
  const failures: { photo: IncomingPhoto; error: unknown }[] = []
  for (const photo of docs) {
    try {
      await lookAt(payload, flow, ask, now, photo)
      result.sorted++
      worked = true
      inARow = 0
    } catch (error) {
      if (error instanceof BadPhoto) { await countAgainst(photo, error.message); continue }
      failures.push({ photo, error })
      if (++inARow === 3 || isFlow(error, 'busy')) break
    }
  }
  for (const { photo, error } of failures) {
    payload.logger.error({ err: error, msg: `사진 정리: 들어온 사진 ${photo.id}을(를) 살펴보지 못함` })
    if (worked) await countAgainst(photo, '여러 번 해 봐도 살펴보지 못함')
    else await change(photo, { tries: photo.tries })   // changes nothing but its place in the queue
  }
  if (failures.length && !worked) result.ok = false
}

async function lookAt(payload: Payload, flow: Flow, ask: Asker, now: Date, photo: IncomingPhoto) {
  const change = (data: Partial<IncomingPhoto>) => payload.update({ collection: 'incoming-photos', id: photo.id, data, ...byProgram })
  const original = await fetchOriginal(flow, photo)
  const hash = createHash('sha256').update(original).digest('hex')
  if (photo.site) {
    const { totalDocs } = await payload.count({ collection: 'incoming-photos', where: { and: [{ hash: { equals: hash } }, { site: { equals: photo.site } }, { id: { not_equals: photo.id } }] } })
    if (totalDocs) return change({ list: 'same', hash })
  }
  const copy = await smallCopy(original).catch(() => { throw new BadPhoto('너무 크거나 손상되어 열 수 없는 사진') })
  await saveCopy(photo.id, copy)
  const { look } = await ask(copy).catch((error: unknown) => { throw isPhotoError(error) ? new BadPhoto('AI가 받지 않은 사진') : error })
  await change({ ...(look && answersOf(look, AGENT)), firstAnswer: look, hash, lookedAt: now.toISOString(), ...(await listFor(payload, photo.site, look, false)) })
}

/** The full-size photo from 플로우. Its address is read again from its post each time, because addresses may expire. */
export async function fetchOriginal(flow: Flow, { postId, attachId }: Pick<IncomingPhoto, 'postId' | 'attachId'>): Promise<Buffer> {
  try {
    const find = async (withComments: boolean) => (await flow.photos(postId, withComments)).find(p => p.attachId === attachId)
    const photo = await find(false) ?? await find(true)
    if (!photo) throw new BadPhoto('플로우에서 지워진 사진')
    return await flow.download(photo.url)
  } catch (error) {
    if (isFlow(error, 'gone')) throw new BadPhoto('플로우에서 지워진 사진')
    if (isFlow(error, 'big')) throw new BadPhoto('40MB가 넘는 사진')
    throw error
  }
}
