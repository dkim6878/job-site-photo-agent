// A copy, to read: it needs the company's admin around it (Payload CMS and a database) and can't run here.
//
// Checks the photo agent (src/agent/) end to end, with a stand-in for 플로우, a made-up AI and an empty database of its
// own: no 플로우 key, no API cost, nothing on the website. It refuses to run on any other database.
// Usage (in admin/, with the practice database running: npm run db):
//   createdb -h /tmp -p 5433 -U postgres agent_check          (once; /opt/homebrew/opt/postgresql@16/bin)
//   DATABASE_URL=postgres://postgres@127.0.0.1:5433/agent_check npx payload run scripts/check-agent.ts
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import Anthropic from '@anthropic-ai/sdk'
import { createLocalReq, getPayload, handleEndpoints } from 'payload'
import sharp from 'sharp'

import { startFlow } from '../../tools/flow_standin.mjs'

const { hostname, pathname } = new URL(process.env.DATABASE_URL ?? 'x:')
if (pathname !== '/agent_check' || !['127.0.0.1', 'localhost'].includes(hostname)) throw new Error('DATABASE_URL must be the empty database agent_check on this computer')
if (process.env.S3_BUCKET) throw new Error('S3_BUCKET must not be set')
const standin = await startFlow(), { state } = standin
// As on the server, with the agent switched on. Set before the admin's own settings are read, which is why it's imported below.
Object.assign(process.env, { FLOW_API_KEY: 'standin-key', FLOW_URL: standin.url, ADMIN_API_KEY: 'website-key', INCOMING_DIR: mkdtempSync(path.join(tmpdir(), 'incoming-')), SITE_URL: '', ALERT_EMAILS: '' })

const waits: unknown[] = [], { setTimeout: wait } = globalThis
globalThis.setTimeout = ((run: () => void, ms?: number, ...rest: unknown[]) => { waits.push(ms); return wait(run, ms, ...rest) }) as typeof setTimeout
const { default: config } = await import('../src/payload.config')
const { sql } = await import('@payloadcms/db-postgres')
const { flowClient, FlowError } = await import('../src/agent/flow')
const { runRound } = await import('../src/agent/round')
const { approve } = await import('../src/agent/approve')
const { readCopy } = await import('../src/agent/copies')
const { AGENT } = await import('../src/agent/settings')
const { answersFor } = await import('../src/agent/rules')
const { FIRST, work } = await import('../src/agent/timer')
const { mailAlarm } = await import('../src/agent/mail')
const { purgeOld } = await import('../src/site')
type Look = import('../src/agent/look').Look
type Blur = import('../src/agent/edits').Blur
type Row = import('../src/payload-types').IncomingPhoto

let failed = 0
const check = (name: string, pass: unknown, seen?: unknown) => {
  if (!pass) failed++
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${pass || seen === undefined ? '' : `: ${JSON.stringify(seen)}`}`)
}

// Uploads go to a folder of their own, not among the practice admin's photos.
const media = (await config).collections.find(c => c.slug === 'media')!.upload
media.staticDir = mkdtempSync(path.join(tmpdir(), 'uploads-'))
const payload = await getPayload({ config })
payload.logger.level = 'silent'
const db = (payload.db as unknown as { drizzle: { execute: (q: unknown) => Promise<{ rows: Record<string, unknown>[] }> } }).drizzle
await db.execute(sql`truncate incoming_photos, flow_projects, sites, _sites_v, media, audit_log, users, payload_folders, agent_state cascade`)
await new Promise(resolve => setTimeout(resolve, 1500))
globalThis.setTimeout = wait
check('scripts: starting Payload sends 플로우 nothing, and does not start the timer', state.requests.length === 0 && !waits.includes(FIRST), [state.requests, waits])

// ── What the checks are made of ──
const PROGRESS: Look = { building: 'yes', finished: 'progress', shows: 'unsure', stage: 'tile', warnings: [], clear: true }
let answer: Look | null = PROGRESS, broken: (() => Error) | null = null, asked = 0
const ask = async () => { asked++; if (broken) throw broken(); return { look: answer, cost: 0 } }
let places: Blur[] | null = [], searched: Buffer[] = []
const find = async (photo: Buffer) => { searched.push(photo); return { blurs: places, cost: 0 } }
const flow = flowClient('standin-key', standin.url, 0)   // no pause between requests: only the real 플로우 has a limit
const round = (more: { full?: boolean; now?: Date; workFor?: number } = {}) => runRound(payload, { flow, find, ask, full: false, ...more })

let colour = 0
const picture = async (name = 'IMG_1.jpg') => {
  const c = ++colour
  return { name, bytes: await sharp({ create: { width: 1600, height: 1200, channels: 3, background: { r: c % 256, g: Math.floor(c / 256), b: 90 } } }).png().toBuffer() }
}
const pictures = (n: number) => Promise.all(Array.from({ length: n }, () => picture()))
const ago = (days: number) => new Date(Date.now() - days * 86400_000)

const staff = await payload.create({ collection: 'users', data: { email: 'check@example.com', name: '점검', password: 'agent-check-only-1' } })
const { token } = await payload.login({ collection: 'users', data: { email: 'check@example.com', password: 'agent-check-only-1' } })
const colleague = await payload.create({ collection: 'users', data: { email: 'other@example.com', name: '동료', password: 'agent-check-only-2' } })
type Who = 'staff' | 'nobody' | 'website'
async function api(method: string, where: string, body?: unknown, who: Who = 'staff') {
  const headers: Record<string, string> = who === 'staff' ? { Authorization: `JWT ${token}` } : who === 'website' ? { 'x-admin-api-key': 'website-key' } : {}
  if (body) headers['Content-Type'] = 'application/json'
  const res = await handleEndpoints({ config, request: new Request(`http://localhost:4175/api${where}`, { method, headers, body: body ? JSON.stringify(body) : undefined }) })
  const isJson = res.headers.get('content-type')?.includes('json')
  return { status: res.status, headers: res.headers, json: isJson ? await res.json() : null, bytes: isJson ? null : Buffer.from(await res.arrayBuffer()) }
}

let nextProject = 200
async function project(name: string, posts: (projectId: string) => Promise<unknown> | void = () => {}, state_: 'ongoing' | 'done' = 'ongoing') {
  const projectId = String(nextProject++)
  state.projects.push({ projectId, title: `${name} 고객 이름`, posts: [] })
  await posts(projectId)
  await round({ full: true })
  const site = await payload.create({ collection: 'sites', draft: true, data: { name, state: state_ } as never })
  const { docs: [row] } = await payload.find({ collection: 'flow-projects', where: { projectId: { equals: projectId } } })
  const connected = await api('PATCH', `/flow-projects/${row.id}`, { site: site.id })
  if (connected.status !== 200) throw new Error(`connecting failed: ${JSON.stringify(connected.json)}`)
  await round()
  return { projectId, site, row }
}
const rows = async (projectId: string) =>
  (await payload.find({ collection: 'incoming-photos', where: { projectId: { equals: projectId } }, pagination: false, depth: 0, sort: 'createdAt' })).docs as Row[]
const lists = async (projectId: string) => (await rows(projectId)).map(r => r.list)
const of = (all: Row[], attachId: string) => all.find(r => r.attachId === attachId)
const downloads = () => state.requests.filter(r => r.includes('FLOW_DOWNLOAD')).length

// ── Connecting ──
{
  // Connected at the very moment the nightly round writes the project's new title.
  const projectId = String(nextProject++), renamed = { projectId, title: '점검 이름 고객 이름', posts: [] }
  state.projects.push(renamed)
  await round({ full: true })
  const { docs: [row] } = await payload.find({ collection: 'flow-projects', where: { projectId: { equals: projectId } } })
  const site = await payload.create({ collection: 'sites', draft: true, data: { name: '점검 이름', state: 'ongoing' } as never })
  const { beforeChange } = payload.collections['flow-projects'].config.hooks
  let connecting: ReturnType<typeof api> | undefined
  const meantime = async () => { if (!connecting) { connecting = api('PATCH', `/flow-projects/${row.id}`, { site: site.id }); await new Promise(resolve => setTimeout(resolve, 200)) } }
  beforeChange!.push(meantime)
  renamed.title = '점검 새 이름 고객 이름'
  await round({ full: true }); const answered = await connecting
  beforeChange!.splice(beforeChange!.indexOf(meantime), 1)
  const after = await payload.findByID({ collection: 'flow-projects', id: row.id, depth: 0 })
  check('connected while the nightly round renames the project: it stays connected', answered?.status === 200 && after.site === site.id && after.title === renamed.title, [answered?.status, after.site === site.id, after.title === renamed.title])
}
let oldPost!: ReturnType<typeof state.addPost>
{
  const before = downloads()
  const a = await project('점검 가', async id => { oldPost = state.addPost(id, await pictures(30), { at: ago(40) }) })
  check('connecting: 30 photos already there are noted as old', (await lists(a.projectId)).join() === Array(30).fill('old').join(), await lists(a.projectId))
  check('connecting: none of them was downloaded', downloads() === before)
  const post = state.addPost(a.projectId, await pictures(2))
  const result = await round()
  const [row] = (await rows(a.projectId)).filter(r => r.attachId === post.images[0])
  check('a photo posted afterwards is sorted', result.added === 2 && result.sorted === 2 && result.ok && row?.list === 'candidate' && row.stage === (AGENT.stages ? 'tile' : null) && (row.firstAnswer as Look | null)?.stage === 'tile', { result, row })
  check('its private copy is 1280 px WebP', await readCopy(row.id).then(c => sharp(c!).metadata()).then(m => m.width === 1280 && m.format === 'webp'))
  check("플로우's file name is not kept", !JSON.stringify(row).includes('IMG_1'))

  // ── Late photos ──
  oldPost.images.push(...state.attach(await pictures(1)))
  state.addComment(oldPost, await pictures(1), { at: ago(39) })
  check('late photo: a normal round misses one added to an old post', (await round()).added === 0)
  const full = await round({ full: true })
  check('late photo: a full round finds it, and one in a comment', full.added === 2 && full.sorted === 2, full)

  // ── Repeats ──
  const count = (await rows(a.projectId)).length
  await round(); await round({ full: true })
  check('repeats: another round adds nothing', (await rows(a.projectId)).length === count)
  const again = await picture()
  state.addPost(a.projectId, [again]); await round()
  const askedBefore = asked
  const repeat = state.addPost(a.projectId, [again]); await round()
  const same = of(await rows(a.projectId), repeat.images[0])
  check('repeats: the same picture in the same site is noted as the same, with no copy and no AI question', same?.list === 'same' && asked === askedBefore && !(await readCopy(same.id)), same)
  const b = await project('점검 나')
  state.addPost(b.projectId, [again]); await round()
  check('repeats: in another site it is sorted as usual', (await lists(b.projectId)).join() === 'candidate', await lists(b.projectId))

  const twin = await picture(), twins = state.addPost(b.projectId, [twin, twin])
  let failOnce = true
  await runRound(payload, { flow, find, full: false, ask: async () => { if (failOnce) { failOnce = false; throw new Error('no answer') } return ask() } })
  await round(); await round()
  const pair = (await rows(b.projectId)).filter(r => twins.images.includes(r.attachId)).map(r => r.list).sort().join()
  check('repeats: two of the same while the AI stops for one: one is sorted, the other noted as the same', pair === 'candidate,same', pair)

  // ── A list that runs the other way ──
  state.oldestFirst = true
  const long = await project('점검 순서', async id => { for (let i = 0; i < 230; i++) state.addPost(id, [], { at: new Date(ago(9).getTime() + i * 60_000) }) })
  const newest = state.addPost(long.projectId, await pictures(1)), found = await round()
  // Not connected to a site yet: when it last had a post decides whether staff are shown it.
  state.projects.push({ projectId: '199', title: '점검 새 현장', posts: [] })
  for (let i = 0; i < 120; i++) state.addPost('199', [], { at: new Date(ago(90).getTime() + i * 60_000) })
  state.addPost('199', [], { at: ago(1) })
  await round({ full: true })
  const { docs: [fresh] } = await payload.find({ collection: 'flow-projects', where: { projectId: { equals: '199' } } })
  check('oldest posts first: a busy project that is not connected yet is not taken for an old one', Date.parse(fresh.lastPostAt!) > ago(2).getTime(), fresh.lastPostAt)
  state.oldestFirst = false
  check('oldest posts first: a new photo on the last page is found by a normal round', found.added === 1 && newest.images.length === 1, found)

  // ── A round cut short ──
  broken = () => new Error('the program stopped here')
  const cut = state.addPost(b.projectId, await pictures(2)); await round()
  check('interrupted: the photos wait', of(await rows(b.projectId), cut.images[0])?.list === 'waiting')
  broken = null
  const short = await round({ workFor: -1 })
  check('out of time: the round ends well, and the photos wait for the next', short.ok && short.sorted === 0 && of(await rows(b.projectId), cut.images[0])?.list === 'waiting', short)
  await round()
  check('interrupted: the next round finishes them', (await rows(b.projectId)).filter(r => cut.images.includes(r.attachId)).map(r => r.list).join() === 'candidate,candidate')
}

// ── Outages ──
{
  const c = await project('점검 다')
  const post = state.addPost(c.projectId, await pictures(5))
  const oks: boolean[] = []
  state.mode = 'down'
  for (let i = 0; i < 6; i++) oks.push((await round()).ok)
  state.mode = 'ok'
  const refuse = (status: number, message: string) => () => Anthropic.APIError.generate(status, { type: 'error', error: { type: 'x', message } }, message, new Headers())
  for (const error of [refuse(401, 'invalid x-api-key'), refuse(429, 'rate limit'), refuse(500, 'internal'), refuse(400, 'Your credit balance is too low'), refuse(529, 'overloaded'), refuse(401, 'again')]) {
    broken = error
    oks.push((await round()).ok)
  }
  broken = null
  const waiting = await rows(c.projectId)
  check('outage: twelve failed rounds count against no photo', oks.every(o => !o) && waiting.length === 5 && waiting.every(r => r.list === 'waiting' && !r.tries), { oks, waiting: waiting.map(r => [r.list, r.tries]) })
  const back = await round()
  check('outage: all are sorted once both work again', back.ok && back.sorted === 5 && post.images.length === 5, back)

  // The AI stops while 플로우 still works. A repeated picture, which needs no AI, comes first.
  const known = await picture()
  state.addPost(c.projectId, [known]); await round()
  state.addPost(c.projectId, [known, ...await pictures(2)])
  broken = refuse(500, 'internal')
  const hidden: boolean[] = []
  for (let i = 0; i < 6; i++) { hidden.push((await round()).ok); state.addPost(c.projectId, [known]) }
  broken = null
  const held = (await rows(c.projectId)).filter(r => r.list === 'waiting')
  check('outage of the AI only: a repeated picture does not hide it, and no photo is blamed', hidden.every(o => !o) && held.length === 2 && held.every(r => !r.tries), { hidden, held: held.map(r => r.tries) })
  await round()

  // ── One bad photo ──
  const good = await pictures(2)
  const bad = state.addPost(c.projectId, [
    { name: 'broken.jpg', bytes: Buffer.from('not a photo') }, { name: 'empty.jpg', bytes: Buffer.alloc(0) },
    { name: 'big.jpg', bytes: Buffer.alloc(41 * 1024 * 1024) }, await picture('gone.jpg'), ...good,
  ])
  state.mode = 'ok'
  broken = () => new Error('noted, then deleted from 플로우'); await round(); broken = null
  state.files.delete(bad.images[3])
  const first = await round()
  let all = await rows(c.projectId)
  check('one bad photo: the others in that round are sorted', first.ok && bad.images.slice(4).every(i => of(all, i)?.list === 'candidate'), first)
  for (let i = 0; i < 5; i++) await round()
  all = await rows(c.projectId)
  check('one bad photo: each of the four ends in 확인 필요 with a reason', bad.images.slice(0, 4).every(i => of(all, i)?.list === 'check' && of(all, i)?.reason), bad.images.slice(0, 4).map(i => [of(all, i)?.list, of(all, i)?.reason]))

  // A link that always fails looks like an outage. Three of them ahead of the queue must not hold up every later photo.
  const stuck = state.addPost(c.projectId, await pictures(4))
  stuck.images.forEach(i => state.forbidden.add(i))
  await round()
  const later = state.addPost(c.projectId, await pictures(2))
  for (let i = 0; i < 3; i++) await round()
  all = await rows(c.projectId)
  check('a link that always fails does not hold up the photos after it', later.images.every(i => of(all, i)?.list === 'candidate'))
  for (let i = 0; i < 8; i++) { state.addPost(c.projectId, await pictures(1)); await round() }
  all = await rows(c.projectId)
  check('and it ends in 확인 필요', stuck.images.every(i => of(all, i)?.list === 'check'), stuck.images.map(i => [of(all, i)?.list, of(all, i)?.tries]))

  // Nobody has seen these, so there is nothing to correct: saving one, also from 안 씀, has it tried again.
  const shut = of(all, stuck.images[0])!, blind = async () => { await api('PATCH', `/incoming-photos/${shut.id}`, { building: 'yes', finished: 'progress', clear: 'yes' }); return of(await rows(c.projectId), shut.attachId)! }
  const saved = await blind(), tried = await round(), stillShut = of(await rows(c.projectId), shut.attachId)
  check('one that was never opened: saving it only has it tried again, once', saved.list === 'waiting' && !saved.finished && tried.ok && stillShut?.list === 'check' && Boolean(stillShut.reason), [saved.list, tried, stillShut?.list])
  const quiet = await round({ full: true }), nextDay = await round()
  all = await rows(c.projectId)
  check('those that could not be opened get one try each night, which is no outage', quiet.ok && nextDay.ok && nextDay.sorted === 0 && stuck.images.every(i => of(all, i)?.list === 'check' && of(all, i)?.tries === 6), [quiet, nextDay, stuck.images.map(i => [of(all, i)?.list, of(all, i)?.tries])])
  await api('POST', '/incoming-photos/skip', { ids: [shut.id] })
  stuck.images.forEach(i => state.forbidden.delete(i))
  await round()
  const byDay = (await rows(c.projectId)).filter(r => stuck.images.includes(r.attachId)).map(r => r.list).sort().join()
  await round({ full: true })
  all = await rows(c.projectId)
  check('and are sorted the night after their links work, but for one marked 안 씀', byDay === 'check,check,check,skipped' && stuck.images.slice(1).every(i => of(all, i)?.list === 'candidate') && of(all, shut.attachId)?.list === 'skipped' && of(all, bad.images[0])?.list === 'check', [byDay, stuck.images.map(i => of(all, i)?.list)])
  const queued = await blind(); await round()
  const opened = of(await rows(c.projectId), shut.attachId)
  check('one marked 안 씀 before it could be opened can be brought back', queued.list === 'waiting' && opened?.list === 'candidate' && Boolean(opened.hash) && Boolean(await readCopy(shut.id)), [queued.list, opened?.list, Boolean(opened?.hash)])

  // The same on quiet days, with no other photo to compare with.
  const alone = state.addPost(c.projectId, await pictures(1)), days = (n: number) => new Date(Date.now() + n * 86400_000)
  state.forbidden.add(alone.images[0])
  for (let i = 0; i < 6; i++) await round({ now: days(2) })
  const patient = of(await rows(c.projectId), alone.images[0])
  for (let i = 0; i < 5; i++) await round({ now: days(4) })
  check('a link that fails with no other photo about is given up after three days, not before', patient?.list === 'waiting' && of(await rows(c.projectId), alone.images[0])?.list === 'check' && (await round()).ok, patient)

  // One project 플로우 no longer shows us.
  const d = await project('점검 라')
  state.projects.splice(state.projects.findIndex(p => p.projectId === c.projectId), 1)
  state.addPost(d.projectId, await pictures(1))
  const partly = await round()
  check('one unreadable project: the others are still sorted, and the round is not called a success', partly.sorted === 1 && !partly.ok, partly)
  const fullAt = async () => (await payload.findGlobal({ slug: 'agent-state' })).lastFullAt, lastFull = await fullAt()
  state.addPost(d.projectId, await pictures(1))
  const night = await round({ full: true })
  check('a full round that missed a project is not noted as done, and still sorts the rest', !night.ok && night.sorted === 1 && await fullAt() === lastFull, night)
  await api('PATCH', `/flow-projects/${c.row.id}`, { site: null })
  check('disconnected: it is no longer read', (await round()).ok)
  await round({ full: true })
  check('a full round that read everything is noted', await fullAt() !== lastFull)
  const noList = { ...flow, projects: async () => { throw new FlowError('shape', 'no projects') } }
  state.addPost(d.projectId, await pictures(1))
  const listless = await runRound(payload, { flow: noList, find, ask, full: true })
  check('the list of projects cannot be read: the connected ones still are', listless.sorted === 1 && !listless.ok, listless)

  // ── The daily limit ──
  const now = new Date('2027-03-02T03:00:00Z')   // noon in Korea
  await db.execute(sql`insert into incoming_photos (attach_id, post_id, project_id, list, looked_at) select 'limit-' || n, '1', 'limit', 'kept', '2027-03-01T15:00:01Z' from generate_series(1, 1999) n`)
  const late = state.addPost(d.projectId, await pictures(3))
  const today = await round({ now })
  check('daily limit: only one of three fits', today.sorted === 1 && today.ok, today)
  const midnight = await round({ now: new Date('2027-03-02T14:59:00Z') })
  const tomorrow = await round({ now: new Date('2027-03-02T15:01:00Z') })
  check('daily limit: the rest follow after midnight in Korea', midnight.sorted === 0 && tomorrow.sorted === 2 && late.images.length === 3, { midnight, tomorrow })
  await db.execute(sql`delete from incoming_photos where project_id = 'limit'`)
}

// ── The site is deleted while its photos wait ──
{
  const e = await project('점검 마')
  broken = () => new Error('wait'); state.addPost(e.projectId, await pictures(2)); await round(); broken = null
  await payload.delete({ collection: 'sites', id: e.site.id })
  const result = await round()
  check('site deleted: the round finishes and its photos end in 확인 필요', result.ok && (await lists(e.projectId)).join() === 'check,check', { result, lists: await lists(e.projectId) })
  const next = await payload.create({ collection: 'sites', draft: true, data: { name: '점검 마 둘', state: 'ongoing' } as never })
  await api('PATCH', `/flow-projects/${e.row.id}`, { site: next.id })
  const moved = await rows(e.projectId)
  check('site deleted: connected to another, its photos go there', moved.length === 2 && moved.every(r => r.site === next.id && r.list === 'candidate'), moved.map(r => [r.site === next.id, r.list, r.reason]))
}

// ── Connected to another site while a round is under way ──
{
  const p = await project('점검 차')   // still 공사 중
  const done = await payload.create({ collection: 'sites', draft: true, data: { name: '점검 카', state: 'done' } as never })
  answer = { ...PROGRESS, finished: 'finished', shows: '욕실', stage: 'none' }
  state.addPost(p.projectId, await pictures(2))
  let first = true
  await runRound(payload, { flow, find, full: false, ask: async () => { if (first) await api('PATCH', `/flow-projects/${p.row.id}`, { site: done.id }); first = false; return ask() } })
  answer = PROGRESS
  const after = await rows(p.projectId)
  check('connected to another site mid-round: the one being looked at and those to come are sorted for that one', after.length === 2 && after.every(r => r.site === done.id && r.list === 'candidate'), after.map(r => [r.site === done.id, r.list, r.reason]))
}

// ── Connected to another site while its posts are being read, or soon after ──
{
  const q = await project('점검 파')
  const right = await payload.create({ collection: 'sites', draft: true, data: { name: '점검 하', state: 'ongoing' } as never })
  await db.execute(sql`update flow_projects set connected_at = now() - interval '10 minutes' where project_id = ${q.projectId}`)
  const post = state.addPost(q.projectId, await pictures(2), { at: new Date(Date.now() - 5 * 60_000) })
  let first = true
  const slow = { ...flow, photos: async (id: string, whole: boolean) => { const found = await flow.photos(id, whole); if (first) await api('PATCH', `/flow-projects/${q.row.id}`, { site: null }); if (first) await api('PATCH', `/flow-projects/${q.row.id}`, { site: right.id }); first = false; return found } }
  await runRound(payload, { flow: slow, find, ask, full: false })
  const none = await rows(q.projectId)
  await round()
  const after = await rows(q.projectId)
  check('connected to another site while its posts are read: none is noted for the wrong one', none.length === 0 && after.length === 2 && after.every(r => r.site === right.id), after.map(r => r.site === right.id))
  check('connected to the right site within the day: photos posted in between are not old', post.images.length === 2 && after.every(r => r.list === 'candidate'), after.map(r => r.list))

  // And while its photos are being written down.
  const wrong = await payload.create({ collection: 'sites', draft: true, data: { name: '점검 허', state: 'ongoing' } as never })
  const { afterChange } = payload.collections['incoming-photos'].config.hooks
  let move = true
  let moving: ReturnType<typeof api> | undefined
  const during = async () => { if (move) { move = false; moving = api('PATCH', `/flow-projects/${q.row.id}`, { site: wrong.id }); await new Promise(resolve => setTimeout(resolve, 200)) } }
  afterChange!.push(during)
  const three = state.addPost(q.projectId, await pictures(3)); await round(); await moving; await round()
  afterChange!.splice(afterChange!.indexOf(during), 1)
  const written = (await rows(q.projectId)).filter(r => three.images.includes(r.attachId))
  check('connected to another site while its photos are noted: all of them go there', written.length === 3 && written.every(r => r.site === wrong.id && r.list === 'candidate'), written.map(r => [r.site === wrong.id, r.list]))
  const { beforeChange } = payload.collections['incoming-photos'].config.hooks
  let correcting: ReturnType<typeof api> | undefined
  const target = written[0]
  const meantime = async () => { if (!correcting) { correcting = api('PATCH', `/incoming-photos/${target.id}`, { clear: 'no' }); await new Promise(resolve => setTimeout(resolve, 200)) } }
  beforeChange!.push(meantime)
  await api('PATCH', `/flow-projects/${q.row.id}`, { site: right.id }); await correcting
  beforeChange!.splice(beforeChange!.indexOf(meantime), 1)
  const kept = of(await rows(q.projectId), target.attachId)
  check('corrected while its project is being moved: both hold', kept?.site === right.id && kept.list === 'kept' && kept.clear === 'no', [kept?.site === right.id, kept?.list])

  // Moved while it is being read, after a post that couldn't be: the round still isn't called a success.
  const odd = state.addPost(q.projectId, await pictures(1), { at: new Date(Date.now() - 4 * 60_000) }), next = state.addPost(q.projectId, await pictures(1), { at: new Date(Date.now() - 3 * 60_000) })
  const oddFlow = { ...flow, photos: async (id: string, whole: boolean) => {
    if (id === odd.postId) throw new FlowError('shape', 'an odd post')
    const found = await flow.photos(id, whole)
    if (id === next.postId) await api('PATCH', `/flow-projects/${q.row.id}`, { site: wrong.id })
    return found
  } }
  const halfRead = await runRound(payload, { flow: oddFlow, find, ask, full: true })
  check('a post that cannot be read, and then the project is moved: the round is not called a success', !halfRead.ok && !of(await rows(q.projectId), next.images[0]), halfRead)
  await api('PATCH', `/flow-projects/${q.row.id}`, { site: right.id }); await round({ full: true })

  // Connected for months, disconnected, and connected again: at once, and after two days.
  const site = (id: string | null) => api('PATCH', `/flow-projects/${q.row.id}`, { site: id })
  await db.execute(sql`update flow_projects set connected_at = now() - interval '90 days' where project_id = ${q.projectId}`)
  await round()
  const between = state.addPost(q.projectId, await pictures(1), { at: new Date(Date.now() - 5 * 60_000) })
  await site(null); await site(right.id); await round()
  check('disconnected and connected again, months after the first time: a photo posted just before is not old', of(await rows(q.projectId), between.images[0])?.list === 'candidate')
  await site(null)
  await db.execute(sql`update flow_projects set listed_at = now() - interval '2 days' where project_id = ${q.projectId}`)
  const away = state.addPost(q.projectId, await pictures(1), { at: ago(1) })
  await site(right.id); await round()
  check('connected again after two days: what was posted meanwhile is old', of(await rows(q.projectId), away.images[0])?.list === 'old')
}

// ── Correcting ──
{
  const f = await project('점검 바')
  answer = { ...PROGRESS, finished: 'finished', shows: '욕실', stage: 'none' }
  state.addPost(f.projectId, await pictures(1)); await round()
  let [row] = await rows(f.projectId)
  check('a finished room in a site still 공사 중 waits for a person', row.list === 'check', row)
  await api('PATCH', `/incoming-photos/${row.id}`, { confirmed: true });
  [row] = await rows(f.projectId)
  check('correcting: confirming it as it is moves it to 홈페이지 후보', row.list === 'candidate' && row.checkedBy === '점검', row)
  await api('PATCH', `/incoming-photos/${row.id}`, { finished: 'progress', stage: 'framing', list: 'used', firstAnswer: null, site: null });
  [row] = await rows(f.projectId)
  check("correcting: sorted again, and the AI's first answer is kept", row.finished === 'progress' && row.list === 'candidate' && (row.firstAnswer as Look | null)?.finished === 'finished' && row.site, row)

  answer = { ...PROGRESS, warnings: ['face'] }
  const post = state.addPost(f.projectId, await pictures(1)); await round()
  let warned = of(await rows(f.projectId), post.images[0])!
  await api('PATCH', `/incoming-photos/${warned.id}`, { warnings: [], confirmed: true })
  warned = of(await rows(f.projectId), post.images[0])!
  check('correcting: a warning cannot be lifted', warned.warnings?.join() === 'face' && warned.list === 'kept', warned)
  answer = PROGRESS

  const skipped = await api('POST', '/incoming-photos/skip', { ids: [row.id] })
  await round(); await round({ full: true });
  [row] = await rows(f.projectId)
  check('안 씀: stays out through later rounds', skipped.json?.skipped === 1 && row.list === 'skipped', { skipped: skipped.json, list: row.list })
  await api('PATCH', `/incoming-photos/${row.id}`, { clear: 'yes', confirmed: true });
  [row] = await rows(f.projectId)
  check('안 씀: correcting it brings it back', row.list === 'candidate', row.list)
  check('안 씀: a wrong request is refused', (await api('POST', '/incoming-photos/skip', { ids: 'all' })).status === 400)

  // Connected to the wrong site at first.
  const other = await payload.create({ collection: 'sites', draft: true, data: { name: '점검 사', state: 'ongoing' } as never })
  await api('PATCH', `/flow-projects/${f.row.id}`, { site: other.id })
  const unused = await rows(f.projectId)
  check('connected to another site: its unused photos move too', unused.length === 2 && unused.every(r => r.site === other.id))
  answer = { ...PROGRESS, finished: 'finished', shows: '욕실', stage: 'none' }
  const room = state.addPost(f.projectId, await pictures(1)); await round(); answer = PROGRESS
  const unsorted = of(await rows(f.projectId), room.images[0])
  const finishedSite = await payload.create({ collection: 'sites', draft: true, data: { name: '점검 거', state: 'done' } as never })
  await api('PATCH', `/flow-projects/${f.row.id}`, { site: finishedSite.id })
  const sorted = of(await rows(f.projectId), room.images[0])
  check('and are sorted again for that site', unsorted?.list === 'check' && sorted?.list === 'candidate' && !sorted.reason && of(await rows(f.projectId), warned.attachId)?.list === 'kept', [unsorted?.list, sorted?.list, sorted?.reason])

  // Two saves over lines that stall, one by someone not signed in. Nobody else waits for them.
  const lines: ReadableStreamDefaultController[] = [], mine_ = { Authorization: `JWT ${token}` }, address = `http://localhost:4175/api/incoming-photos/${sorted!.id}`
  const slowly = (headers: object) => handleEndpoints({ config, request: new Request(address, { method: 'PATCH', headers: { 'Content-Type': 'application/json', ...headers }, body: new ReadableStream({ start: line => { lines.push(line) } }), duplex: 'half' } as RequestInit) })
  const stalled = [slowly({}), slowly(mine_)]
  await new Promise(resolve => setTimeout(resolve, 300))
  const form = new FormData(); form.set('_payload', JSON.stringify({ shows: '방' }))   // as the admin's own screen sends it
  const through = await Promise.race([handleEndpoints({ config, request: new Request(address, { method: 'PATCH', headers: mine_, body: form }) }).then(r => r.status), new Promise(resolve => setTimeout(() => resolve('still waiting'), 5000))])
  const meanwhileShows = of(await rows(f.projectId), sorted!.attachId)?.shows
  for (const line of lines) try { line.enqueue(Buffer.from('{"clear":"no"}')); line.close() } catch { /* already refused */ }
  const arrived = (await Promise.all(stalled)).map(r => r.status), lateSave = of(await rows(f.projectId), sorted!.attachId)
  check('a save over a line that stalls holds up nobody else, and is saved once it arrives', through === 200 && meanwhileShows === '방' && arrived.join() === '401,200' && lateSave?.clear === 'no' && lateSave.shows === '방', [through, meanwhileShows, arrived, lateSave?.clear, lateSave?.shows])

  // ── Who may see them ──
  for (const who of ['nobody', 'website'] as const) {
    const refused = [
      await api('GET', '/incoming-photos', undefined, who), await api('GET', '/flow-projects', undefined, who), await api('GET', '/globals/agent-state', undefined, who),
      await api('GET', `/incoming-photos/${row.id}`, undefined, who), await api('GET', `/incoming-photos/${row.id}/copy`, undefined, who), await api('GET', `/incoming-photos/${row.id}/large`, undefined, who),
      await api('POST', '/incoming-photos/skip', { ids: [row.id] }, who), await api('PATCH', `/incoming-photos/${row.id}`, { clear: 'no' }, who),
    ].map(r => r.status)
    check(`access: ${who} is refused everywhere`, refused.every(s => s === 401 || s === 403), refused)
  }
  const copy = await api('GET', `/incoming-photos/${row.id}/copy`)
  check('access: staff get the copy, and nothing may keep it', copy.status === 200 && copy.headers.get('content-type') === 'image/webp' && copy.headers.get('cache-control') === 'private, no-store')
  const large = await api('GET', `/incoming-photos/${row.id}/large`), size = await sharp(large.bytes!).metadata()
  check('원본 크기로 보기: staff get it full size, and nothing may keep it', large.status === 200 && size.width === 1600 && size.format === 'webp' && large.headers.get('cache-control') === 'private, no-store', [large.status, size.width])
  check('access: staff cannot create or delete one', [(await api('POST', '/incoming-photos', { attachId: 'x', postId: '1', projectId: '1' })).status, (await api('DELETE', `/incoming-photos/${row.id}`)).status].every(s => s === 403))
  const soFar = (await payload.count({ collection: 'audit-log' })).totalDocs
  await api('GET', '/incoming-photos'); await api('GET', '/flow-projects')
  const log = (await payload.find({ collection: 'audit-log', pagination: false, sort: 'createdAt' })).docs.slice(soFar)
  check('접속 기록: opening either list is noted, by number only', log.map(l => `${l.target} ${l.action}`).sort().join() === 'flow-projects read,incoming-photos read' && log.every(l => !l.fields && !l.title && /^[0-9a-f, -]+$/.test(l.docs ?? '')), log)

  // ── The yearly clean-up ──
  await db.execute(sql`insert into incoming_photos (attach_id, post_id, project_id, list, created_at) values ('stubborn', '1', 'stubborn', 'kept', now() - interval '400 days')`)
  const [stubborn] = await rows('stubborn'), inTheWay = path.join(process.env.INCOMING_DIR!, `${stubborn.id}.webp`)
  mkdirSync(inTheWay)   // a folder can't be deleted as a file
  await db.execute(sql`update incoming_photos set created_at = now() - interval '366 days' where id = ${row.id}`)
  await purgeOld(payload)
  rmdirSync(inTheWay)
  const left = (await rows('stubborn'))[0].list
  await purgeOld(payload)
  check('clean-up: one that cannot be deleted is left, and goes the next time', left === 'kept' && (await rows('stubborn'))[0].list === 'old', left)
  const [purged] = await rows(f.projectId)
  check('clean-up: after a year the copy and the answers are gone', purged.list === 'old' && !purged.stage && !purged.firstAnswer && !purged.hash && !(await readCopy(purged.id)), purged)
  await round({ full: true })
  check('clean-up: and it is not fetched again', (await rows(f.projectId))[0].list === 'old')
}

// ── Putting photos in a site's draft ──
{
  const add = (ids: string[], who: Who = 'staff', body: object = { confirmed: true }) => api('POST', '/incoming-photos/approve', { ids, ...body }, who)
  const upload = async (n: number) => {
    const ids: string[] = []
    for (let i = 0; i < n; i++) {
      const { name, bytes } = await picture(`staff-${i}.png`)
      ids.push((await payload.create({ collection: 'media', data: { alt: '직원이 올린 사진' }, file: { data: bytes, name, mimetype: 'image/png', size: bytes.length } })).id)
    }
    return ids
  }
  const draftOf = (id: string) => payload.findByID({ collection: 'sites', id, draft: true, depth: 0 })
  const photos = async () => (await payload.count({ collection: 'media' })).totalDocs
  const post = async (projectId: string, look: Look, n = 1) => {
    answer = look
    const { images } = state.addPost(projectId, await pictures(n)); await round()
    answer = PROGRESS
    const all = await rows(projectId)
    return images.map(i => of(all, i)!)
  }
  const BATH: Look = { ...PROGRESS, finished: 'finished', shows: '욕실', stage: 'none' }

  const g = await project('점검 아', undefined, 'done')
  const own = await upload(1)
  await payload.update({ collection: 'sites', id: g.site.id, data: { shownPhotos: own, _status: 'published' } })
  await payload.update({ collection: 'sites', id: g.site.id, draft: true, data: { structure: '직원이 고친 초안' } })
  const [bath] = await post(g.projectId, BATH), [tile] = await post(g.projectId, PROGRESS)
  const [face] = await post(g.projectId, { ...BATH, warnings: ['face'] })

  // Refusals first, while there is something that could be added.
  const before = await photos()
  const refused = [(await add([bath.id], 'nobody')).status, (await add([bath.id], 'website')).status, (await add([bath.id], 'staff', {})).status, (await add([bath.id], 'staff', { confirmed: 'yes' })).status, (await add([])).status]
  check('adding: refused when signed out, with the website key, unconfirmed or empty', refused.join() === '401,401,400,400,400', refused)
  const warned = await add([face.id])
  check('adding: a photo with a warning is refused', warned.json?.added === 0 && warned.json.problems.length === 1, warned.json)
  check('adding: nothing was added by any of these', await photos() === before && (await draftOf(g.site.id)).shownPhotos?.length === 1)

  // Someone else has the site open.
  const lock = await payload.create({ collection: 'payload-locked-documents', data: { document: { relationTo: 'sites', value: g.site.id }, user: { relationTo: 'users', value: colleague.id } } })
  const calls = downloads()
  const busy = await add([bath.id])
  check('adding: refused while a colleague is editing the site, before anything is downloaded', busy.json?.added === 0 && /고치고/.test(busy.json.problems[0]) && downloads() === calls, busy.json)
  await payload.delete({ collection: 'payload-locked-documents', id: lock.id })

  // The menu on a tile (components/IncomingGrid.tsx), as staff use it while the AI's stages are off.
  const tagged = await api('PATCH', `/incoming-photos/${tile.id}`, answersFor('progress:tile'))
  check('the menu on a tile: saved, sorted, and marked with who did it', tagged.json?.doc?.stage === 'tile' && tagged.json.doc.list === 'candidate' && tagged.json.doc.checkedBy === '점검', tagged.json)
  const warnedStill = await api('PATCH', `/incoming-photos/${face.id}`, answersFor('finished:욕실'))
  check('the menu on a tile: it cannot clear a warning', warnedStill.json?.doc?.list === 'kept' && warnedStill.json.doc.warnings?.join() === 'face', warnedStill.json)
  const logged = (await payload.count({ collection: 'audit-log' })).totalDocs
  const done = await add([tile.id, bath.id])
  const site = await draftOf(g.site.id), live = await payload.findByID({ collection: 'sites', id: g.site.id, draft: false, depth: 0 })
  const [mine, first, second] = await Promise.all((site.shownPhotos as string[]).map(id => payload.findByID({ collection: 'media', id, depth: 0 })))
  check('adding: two photos go to the end of the draft, in the order picked', done.json?.added === 2 && !done.json.problems.length && mine.id === own[0] && first.stage === 'tile' && second.area === '욕실', { done: done.json, shown: site.shownPhotos })
  check('adding: 분류 and 공정 단계', first.area === '공사 과정' && !second.stage, [first.area, second.stage])
  check('adding: named by its content, described by site and what it shows', /^flow-[0-9a-f]{12}\.webp$/.test(first.filename!) && first.alt === '점검 아 타일·도기' && second.alt === '점검 아 욕실', [first.filename, first.alt, second.alt])
  check("adding: a staff member's draft edit stays, and the published page is as it was", site.structure === '직원이 고친 초안' && live._status === 'published' && live.shownPhotos?.length === 1 && !live.structure, { site: site.structure, live: live.structure })
  const names: string[] = []
  for (let at = second.folder as string | null | undefined; at;) {
    const folder = await payload.findByID({ collection: 'payload-folders', id: at, depth: 0 })
    names.unshift(folder.name); at = folder.folder as string | null
  }
  check('adding: its folder in 사진 보관함', names.join('/') === `시공 현장/점검 아 · ${site.slug}/욕실`, names)
  const used = (await rows(g.projectId)).filter(r => r.id === tile.id || r.id === bath.id)
  check('adding: both are marked as used', used.length === 2 && used.every(r => r.list === 'used' && r.photo), used.map(r => r.list))
  const log = (await payload.find({ collection: 'audit-log', pagination: false, sort: 'createdAt' })).docs.slice(logged)
  const lines = log.map(l => `${l.target} ${l.action}`).sort().join()
  check('adding: 접속 기록 has the photos, the site and the entries, by staff member', lines === 'incoming-photos update,incoming-photos update,media create,media create,sites update' && log.every(l => l.who?.includes('점검') && !l.fields?.includes('현장')), [lines, log.map(l => l.fields)])
  await payload.update({ collection: 'sites', id: g.site.id, data: { ...site, _status: 'published' } as never })
  check('adding: the site can then be published', (await payload.findByID({ collection: 'sites', id: g.site.id, draft: false, depth: 0 })).shownPhotos?.length === 3)

  // An iPhone's own format.
  const live2 = state.addPost(g.projectId, [{ name: 'IMG_2.HEIC', bytes: readFileSync(path.join(import.meta.dirname, '../../tools/tiny.heic')) }])
  answer = BATH; await round(); answer = PROGRESS
  const heic = of(await rows(g.projectId), live2.images[0])!, heicAdded = await add([heic.id])
  const inMedia = await payload.findByID({ collection: 'media', id: (await rows(g.projectId)).find(r => r.id === heic.id)!.photo as string, depth: 0 }).catch(() => null)
  check('an iPhone photo (HEIC): sorted, and added as WebP', heic.list === 'candidate' && heicAdded.json?.added === 1 && inMedia?.mimeType === 'image/webp' && inMedia.width === 64, { list: heic.list, added: heicAdded.json, media: [inMedia?.mimeType, inMedia?.width] })

  // A phone writes the place in the file. In 사진 보관함 anyone could read it.
  const placed = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#753' } }).withExif({ IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '37/1 30/1 0/1' } }).jpeg().toBuffer()
  const where = state.addPost(g.projectId, [{ name: 'IMG_3.jpg', bytes: placed }])
  answer = BATH; await round(); answer = PROGRESS
  const there = of(await rows(g.projectId), where.images[0])!
  await add([there.id])
  const saved = await payload.findByID({ collection: 'media', id: of(await rows(g.projectId), there.attachId)!.photo as string, depth: 0 })
  const files = [saved.filename!, ...Object.values(saved.sizes ?? {}).flatMap(size => size?.filename ?? [])]
  const left = await Promise.all(files.map(async name => (await sharp(path.join(media.staticDir!, name)).metadata()).exif))
  check('the place a photo was taken is in none of the files put in 사진 보관함', Boolean((await sharp(placed).metadata()).exif) && files.length > 1 && left.every(exif => !exif), [files.length, left.map(Boolean)])

  // Other kinds of picture, and my own open tab doesn't stop me.
  const drawn = sharp({ create: { width: 300, height: 200, channels: 3, background: '#357' } })
  const kinds = state.addPost(g.projectId, [{ name: 'a.webp', bytes: await drawn.clone().webp().toBuffer() }, { name: 'a.avif', bytes: await drawn.clone().avif().toBuffer() }])
  answer = BATH; await round(); answer = PROGRESS
  await payload.create({ collection: 'payload-locked-documents', data: { document: { relationTo: 'sites', value: g.site.id }, user: { relationTo: 'users', value: staff.id } } })
  const others = await add((await rows(g.projectId)).filter(r => kinds.images.includes(r.attachId)).map(r => r.id))
  check('WebP and AVIF photos are added too, also with the site open in my own tab', others.json?.added === 2 && others.json.sites.join() === g.site.id, others.json)
  const shownNow = async () => (await draftOf(g.site.id)).shownPhotos?.length, base = (await shownNow())!

  // Two presses at once.
  const [twice] = await post(g.projectId, BATH), had = await photos()
  const both = await Promise.all([add([twice.id]), add([twice.id])])
  // The same picture again, and then the project turns out to belong to another site. The first one stays in this draft.
  const twinAgain = state.addPost(g.projectId, [{ name: 'IMG_9.jpg', bytes: state.files.get(twice.attachId)!.bytes }]); answer = BATH; await round()
  const asRepeat = of(await rows(g.projectId), twinAgain.images[0])?.list
  const away = await payload.create({ collection: 'sites', draft: true, data: { name: '점검 저', state: 'done' } as never })
  await api('PATCH', `/flow-projects/${g.row.id}`, { site: away.id })
  const unopened = of(await rows(g.projectId), twinAgain.images[0])   // it never had a copy, so it counts as one nobody has opened
  await round(); answer = PROGRESS
  const onItsOwn = of(await rows(g.projectId), twinAgain.images[0])
  check('a repeat of a photo that stays behind in the old draft is opened and sorted for the new site', asRepeat === 'same' && unopened?.list === 'waiting' && !unopened.hash && onItsOwn?.list === 'candidate' && onItsOwn.site === away.id && Boolean(await readCopy(onItsOwn.id)), [asRepeat, unopened?.list, Boolean(unopened?.hash), onItsOwn?.list])
  // Moved, while the AI looks at it, to a site that has the same picture already.
  const known = state.addPost(g.projectId, [{ name: 'IMG_8.jpg', bytes: state.files.get(bath.attachId)!.bytes }])
  await runRound(payload, { flow, find, full: false, ask: async () => { await api('PATCH', `/flow-projects/${g.row.id}`, { site: g.site.id }); return { look: BATH, cost: 0 } } })
  check('moved, while the AI looks at it, to a site that has it already: noted as the same', of(await rows(g.projectId), known.images[0])?.list === 'same', of(await rows(g.projectId), known.images[0])?.list)
  await api('PATCH', `/flow-projects/${g.row.id}`, { site: g.site.id })
  check('two presses at once: one photo', both.map(b => b.json?.added).sort().join() === '0,1' && await photos() === had + 1 && await shownNow() === base + 1, both.map(b => b.json))

  // One original is gone from 플로우.
  const three = await post(g.projectId, BATH, 3)
  state.files.delete(three[1].attachId)
  const partly = await add(three.map(r => r.id))
  check('an original gone from 플로우: named, and the others are added', partly.json?.added === 2 && partly.json.problems.length === 1 && /지워진/.test(partly.json.problems[0]) && await shownNow() === base + 3, partly.json)

  // 플로우 stops answering.
  const five = await post(g.projectId, BATH, 5), count = await photos()
  state.mode = 'down'
  const asked_ = state.requests.length, outage = await add(five.map(r => r.id))
  state.mode = 'ok'
  check('플로우 not answering: it stops after three, and nothing is added', outage.json?.added === 0 && /옮기지 못했습니다/.test(outage.json.problems[0]) && state.requests.length - asked_ === 3 && await photos() === count, { json: outage.json, requests: state.requests.length - asked_ })

  const elsewhere = await project('점검 버', undefined, 'done'), [far] = await post(elsewhere.projectId, BATH)
  state.mode = 'down'
  const asked2 = state.requests.length, both2 = await add([...five.slice(0, 3).map(r => r.id), far.id])
  state.mode = 'ok'
  check('플로우 not answering: photos of other sites are not tried either', both2.json?.added === 0 && state.requests.length - asked2 === 3 && !state.requests.slice(asked2).some(r => r.includes(`/${far.postId}`)), { json: both2.json, requests: state.requests.length - asked2 })

  // The uploads are done, and then the database fails.
  const uploads = payload.collections.media.config.hooks.afterChange!, finding = payload.db.find
  let refusedReads = 0
  const cutOff = () => { payload.db.find = async args => { if (args.collection === 'incoming-photos') { refusedReads++; throw new Error('no answer') } return finding.call(payload.db, args) as never } }
  uploads.push(cutOff)
  const stranded = await add([five[0].id])
  uploads.splice(uploads.indexOf(cutOff), 1); payload.db.find = finding
  check('the database fails after the uploads: they are deleted again', refusedReads > 0 && stranded.json?.added === 0 && stranded.json.problems.length === 1 && await photos() === count, [stranded.status, await photos() - count])

  // Saving the site fails after the uploads.
  const fail = () => { throw new Error('the database said no') }
  const { beforeChange } = payload.collections.sites.config.hooks
  beforeChange!.push(fail)
  const broke = await add([five[0].id])
  beforeChange!.splice(beforeChange!.indexOf(fail), 1)
  check('the site cannot be saved: the uploaded photo is deleted again', broke.json?.added === 0 && broke.json.problems.length === 1 && await photos() === count && of(await rows(g.projectId), five[0].attachId)?.list === 'candidate', broke.json)
  // Nor can it be deleted then: someone has to know which one is still there.
  const { beforeDelete } = payload.collections.media.config.hooks
  beforeChange!.push(fail); beforeDelete!.push(fail)
  const leftThere = await add([five[0].id])
  beforeChange!.splice(beforeChange!.indexOf(fail), 1); beforeDelete!.splice(beforeDelete!.indexOf(fail), 1)
  const { docs: [remains] } = await payload.find({ collection: 'media', sort: '-createdAt', limit: 1, depth: 0 })
  check('and if it cannot be deleted either, staff are told which one to delete', await photos() === count + 1 && Boolean(leftThere.json?.problems.some((p: string) => p.includes(remains.filename!))), leftThere.json)
  await payload.delete({ collection: 'media', id: remains.id })
  // The site turns out not to be finished while its photo is being moved.
  const reopen = async () => { await db.execute(sql`update sites set state = 'ongoing' where id = ${elsewhere.site.id}`) }
  uploads.push(reopen)
  const reopened = await add([far.id])
  uploads.splice(uploads.indexOf(reopen), 1)
  check('its site is no longer marked as done by the time it is saved: a photo that looks finished stays out', reopened.json?.added === 0 && /후보가 아니어서/.test(reopened.json.problems[0]) && await photos() === count && !(await draftOf(elsewhere.site.id)).shownPhotos?.length, reopened.json)
  // The last step of saving fails: Payload then undoes it all without a word.
  const commit = payload.db.commitTransaction, marking = payload.collections['incoming-photos'].config.hooks.afterChange!
  let theirs: unknown
  const watch = ({ req }: { req: { transactionID?: unknown } }) => { theirs = req.transactionID }
  marking.push(watch as never)
  let undone = 0
  payload.db.commitTransaction = async id => { if (!theirs || await id !== theirs) return commit.call(payload.db, id); undone++; return payload.db.rollbackTransaction(await id) }
  const unkept = await add([five[0].id])
  payload.db.commitTransaction = commit
  marking.splice(marking.indexOf(watch as never), 1)
  check('the database does not keep it: said so, and the uploaded photo is deleted again', undone === 1 && /저장하지 못해/.test(unkept.json?.problems[0]) && unkept.json?.added === 0 && unkept.json.sites.length === 0 && await photos() === count && await shownNow() === base + 3, unkept.json)
  // The same step works, but the program can't see that it did.
  const counting = payload.db.count
  payload.db.count = async args => { if (JSON.stringify(args.where ?? {}).includes('"photo"')) throw new Error('no answer'); return counting.call(payload.db, args) }
  const unsure = await add([five[0].id])
  payload.db.count = counting
  check('saved, but that cannot be checked: an error, and nothing that is in the draft is deleted', unsure.status === 500 && await photos() === count + 1 && await shownNow() === base + 4, [unsure.status, await photos() - count])

  // A colleague corrects one and marks another 안 씀 while they are being moved.
  const { afterChange } = payload.collections.media.config.hooks
  let once = true, uploadedThen = 0
  const meanwhile = async () => {
    uploadedThen++
    if (!once) return
    once = false
    await api('PATCH', `/incoming-photos/${five[2].id}`, { finished: 'progress' })
    await api('POST', '/incoming-photos/skip', { ids: [five[3].id] })
  }
  afterChange!.push(meanwhile)
  const raced = await add([five[2].id, five[3].id, five[4].id])
  afterChange!.splice(afterChange!.indexOf(meanwhile), 1)
  const end = await rows(g.projectId)
  check('corrected or marked 안 씀 while being moved: those two stay out; the one not uploaded yet never is, and the other is deleted', uploadedThen === 2 && raced.json?.added === 1 && raced.json.problems.length === 2 && of(end, five[2].attachId)?.list === 'candidate' && of(end, five[3].attachId)?.list === 'skipped' && of(end, five[4].attachId)?.list === 'used' && await photos() === count + 2, raced.json)

  // A colleague marks one 안 씀 at the very moment it is being saved: one of the two happens, never half of each.
  const [contested] = await post(g.projectId, BATH), saving = payload.collections.sites.config.hooks.beforeChange!
  let skipping: ReturnType<typeof api> | undefined
  const atOnce = async () => { skipping ??= api('POST', '/incoming-photos/skip', { ids: [contested.id] }); await new Promise(resolve => setTimeout(resolve, 300)) }
  saving.push(atOnce)
  const kept = await add([contested.id]), tooLate = await skipping!, end2 = await rows(g.projectId)
  saving.splice(saving.indexOf(atOnce), 1)
  check('marked 안 씀 at the moment it is saved: it stays in the draft, and the colleague is told', kept.json?.added === 1 && tooLate.json?.skipped === 0 && of(await rows(g.projectId), contested.attachId)?.list === 'used' && ((await draftOf(g.site.id)).shownPhotos as string[]).filter(id => id === (of(end2, contested.attachId)?.photo as string)).length === 1, [kept.json, tooLate.json])

  // Everyone at once, more of them than the database has connections. Whoever comes first, nothing may hang or be left half done.
  const crowd = await post(g.projectId, BATH, 8), crowdIds = crowd.map(r => r.id), inMediaBefore = await photos(), started = Date.now()
  const answers = await Promise.all([
    add(crowdIds.slice(0, 5)), add(crowdIds.slice(3).reverse()), api('POST', '/incoming-photos/skip', { ids: [crowdIds[6], crowdIds[1]] }), api('POST', '/incoming-photos/skip', { ids: [crowdIds[4], crowdIds[7], crowdIds[0]] }),
    ...crowdIds.map(id => api('PATCH', `/incoming-photos/${id}`, { shows: '방' })), ...crowdIds.map(id => api('PATCH', `/incoming-photos/${id}`, { confirmed: true })),
    api('PATCH', `/flow-projects/${g.row.id}`, { site: away.id }), round(), round({ full: true }),
  ])
  const statuses = answers.flatMap(a => ('status' in a ? [a.status] : [])), settled = (await rows(g.projectId)).filter(r => crowdIds.includes(r.id))
  const drafts: Record<string, string[]> = Object.fromEntries(await Promise.all([g.site.id, away.id].map(async id => [id, (await draftOf(id)).shownPhotos ?? []])))
  const usedNow = settled.filter(r => r.list === 'used'), unusedNow = settled.filter(r => r.list !== 'used')
  check('everyone at once: all are answered, each photo is in one draft or in none, and the rest went with their project',
    statuses.every(s => s === 200 || s === 400) && Date.now() - started < 25_000 && settled.length === 8 && new Set(usedNow.map(r => r.photo)).size === usedNow.length && usedNow.every(r => drafts[r.site as string].filter(id => id === r.photo).length === 1) && unusedNow.every(r => !r.photo && r.site === away.id) && await photos() === inMediaBefore + usedNow.length,
    { statuses, ms: Date.now() - started, lists: settled.map(r => r.list), media: await photos() - inMediaBefore })
  await api('PATCH', `/flow-projects/${g.row.id}`, { site: g.site.id })

  const { docs: entries } = await payload.find({ collection: 'media', pagination: false, depth: 0 })
  const theirFiles = entries.flatMap(m => [m.filename, ...Object.values(m.sizes ?? {}).map(size => size?.filename)]), leftOver = readdirSync(media.staticDir!).filter(name => !theirFiles.includes(name))
  check('every photo that was taken out of 사진 보관함 again is gone from the disk too', leftOver.length === 0 && theirFiles.length > 0, leftOver)

  // The file in 플로우 is no longer the one that was looked at.
  const total = await photos()
  const [swapped] = await post(g.projectId, BATH)
  state.files.get(swapped.attachId)!.bytes = (await picture()).bytes
  let made = 0
  const making = () => { made++ }
  uploads.push(making)
  const different = await add([swapped.id])
  uploads.splice(uploads.indexOf(making), 1)
  check('another picture in its place in 플로우: refused, and never uploaded', different.json?.added === 0 && /같은 파일/.test(different.json.problems[0]) && made === 0 && await photos() === total, different.json)
  const shownLarge = await api('GET', `/incoming-photos/${swapped.id}/large`)
  check('원본 크기로 보기: another picture in its place is not shown as this one', shownLarge.status === 409, shownLarge.status)

  // No time left.
  const [slowOne] = await post(g.projectId, BATH), before_ = state.requests.length
  const late = await approve(await createLocalReq({ user: { ...staff, collection: 'users' } as never }, payload), [slowOne.id], flow, -1)
  check('out of time: nothing more is begun, and it says how many are left', late.added === 0 && /1장은 넣지 않았습니다/.test(late.problems[0]) && state.requests.length === before_, late)

  // Looked finished in an unfinished site, which is finished by now: still a person's to check.
  const r = await project('점검 너')
  const [early] = await post(r.projectId, BATH)
  await db.execute(sql`update sites set state = 'done' where id = ${r.site.id}`)
  check('one still in 확인 필요 is refused, also once its site is finished', early.list === 'check' && (await add([early.id])).json?.added === 0)

  // Someone else marked it 안 씀 meanwhile.
  await api('POST', '/incoming-photos/skip', { ids: [five[1].id] })
  check('one a colleague marked 안 씀 is refused', (await add([five[1].id])).json?.added === 0)

  // The page is nearly full.
  const h = await project('점검 자', undefined, 'done')
  await payload.update({ collection: 'sites', id: h.site.id, draft: true, data: { shownPhotos: await upload(145) } })
  const ten = await post(h.projectId, BATH, 10), full = await add(ten.map(r => r.id))
  check('full: 145 shown and 10 chosen adds none, and says 5 more fit', full.json?.added === 0 && /이미 145장이 있어 5장만 더/.test(full.json.problems[0]) && (await draftOf(h.site.id)).shownPhotos?.length === 145, full.json)
  check('full: five do fit', (await add(ten.slice(0, 5).map(r => r.id))).json?.added === 5 && (await draftOf(h.site.id)).shownPhotos?.length === 150)

  await payload.delete({ collection: 'sites', id: h.site.id })
  const deleted = await add([ten[9].id])
  check('site deleted: refused with a message', deleted.json?.added === 0 && deleted.json.problems.length === 1, deleted.json)
}

// ── Blurred and straightened ──
{
  // A house front leaning 3 degrees to the right, with fine stripes where a face and a plate would be.
  const front = async (shade: string) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="2400" height="1800"><defs><pattern id="s" width="16" height="16" patternUnits="userSpaceOnUse"><rect width="8" height="16" fill="#000"/><rect x="8" width="8" height="16" fill="#fff"/></pattern></defs>
    <rect width="2400" height="1800" fill="${shade}"/><g transform="rotate(3 1200 900)">${[120, 600, 1560, 2040].map(x => `<rect x="${x}" y="240" width="240" height="1280" fill="#345"/>`).join('')}</g><rect x="1080" y="780" width="240" height="240" fill="url(#s)"/></svg>`)).jpeg({ quality: 95 }).toBuffer()
  const face: Blur = { what: 'face', left: 0.45, top: 780 / 1800, right: 0.55, bottom: 1020 / 1800 }
  /** How striped the middle of a picture still is. */
  const middle = async (data: Buffer) => {
    const { width, height } = await sharp(data).metadata(), size = Math.round(width / 16)
    return (await sharp(await sharp(data).extract({ left: Math.round((width - size) / 2), top: Math.round((height - size) / 2), width: size, height: size }).png().toBuffer()).stats()).channels[0].stdev
  }
  const k = await project('점검 거', undefined, 'done')
  const BATH: Look = { ...PROGRESS, finished: 'finished', shows: '욕실', stage: 'none' }
  const post = async (look: Look, boxes: Blur[] | null, shade: string) => {
    answer = look; places = boxes; searched = []
    const { images } = state.addPost(k.projectId, [{ name: 'IMG_9.jpg', bytes: await front(shade) }]); await round()
    answer = PROGRESS; places = []
    return of(await rows(k.projectId), images[0])!
  }
  const again = async (id: string) => payload.findByID({ collection: 'incoming-photos', id, depth: 0 })

  const seen = await post({ ...BATH, warnings: ['face'] }, [face], '#cdb')
  check('blurring: a photo with a face becomes a candidate once the face has a box', seen.list === 'candidate' && !seen.warnings?.length && (seen.blurs as Blur[])?.length === 1 && (seen.firstAnswer as Look | null)?.warnings.join() === 'face', seen)
  check('straightening: its slant is measured', Math.abs((seen.tilt ?? 0) - 3) <= 0.5, seen.tilt)
  check('blurring: the AI looked for things to blur in a larger copy', searched.length === 1 && (await sharp(searched[0]).metadata()).width === 1900)
  const untouched = (await readCopy(seen.id))!, copy = (await api('GET', `/incoming-photos/${seen.id}/copy`)).bytes!, large = (await api('GET', `/incoming-photos/${seen.id}/large`)).bytes!
  const striped = await Promise.all([untouched, copy, large].map(middle))
  check('blurring: staff see it blurred, small and large', striped[0] > 60 && striped[1] < 15 && striped[2] < 15, striped)
  const widths = await Promise.all([copy, large].map(async data => (await sharp(data).metadata()).width))
  check('straightening: staff see it trimmed', widths[0] < 1280 && widths[0] > 1100 && widths[1] < 2400 && widths[1] > 2100, widths)
  const added = await api('POST', '/incoming-photos/approve', { ids: [seen.id], confirmed: true }), inMedia = await payload.findByID({ collection: 'media', id: (await again(seen.id)).photo as string, depth: 0 })
  const files = [inMedia.filename!, ...Object.values(inMedia.sizes ?? {}).flatMap(size => size?.filename ?? [])]
  const inFiles = await Promise.all(files.map(async name => middle(readFileSync(path.join(media.staticDir!, name)))))
  check('blurring: every file put in 사진 보관함 is blurred', added.json?.added === 1 && files.length > 1 && inFiles.every(s => s < 15), inFiles)
  check('straightening: and is the picture staff saw', inMedia.width === widths[1], [inMedia.width, widths[1]])

  const half = await post({ ...BATH, warnings: ['face', 'plate'] }, [face], '#cda')
  check('blurring: something seen that no box was given for keeps the photo out', half.list === 'kept' && half.warnings?.join() === 'plate', half)
  const missed = await post(BATH, [face], '#cd9')
  check('blurring: a face only the second look finds is blurred too', missed.list === 'candidate' && (missed.blurs as Blur[])?.length === 1, missed)

  const silent = await post(BATH, null, '#cd8'), warned = await post({ ...BATH, warnings: ['face'] }, null, '#cd7')
  check('blurring: with no answer about it, a person looks', silent.list === 'check' && warned.list === 'check', [silent.list, warned.list])
  await api('PATCH', `/incoming-photos/${silent.id}`, answersFor('finished:욕실')); await api('PATCH', `/incoming-photos/${warned.id}`, answersFor('finished:욕실'))
  check('blurring: and can use it, unless the first look saw a face', (await again(silent.id)).list === 'candidate' && (await again(warned.id)).list === 'kept')

  await api('PATCH', `/incoming-photos/${missed.id}`, { tilt: 0, blurs: [] })
  const turned = await again(missed.id), asTaken = (await api('GET', `/incoming-photos/${missed.id}/copy`)).bytes!
  check('straightening: staff can undo it, but not the blurring', turned.tilt === 0 && (turned.blurs as Blur[])?.length === 1 && (await sharp(asTaken).metadata()).width === 1280 && await middle(asTaken) < 15, turned)
  check('straightening: too large an angle is refused', (await api('PATCH', `/incoming-photos/${missed.id}`, { tilt: 30 })).status === 400)

  for (const [look, shade] of [[{ ...BATH, building: 'no' }, '#cd6'], [{ ...BATH, clear: false }, '#cd5'], [{ ...BATH, warnings: ['paperwork'] }, '#cd4']] as [Look, string][]) {
    const out = await post(look, [face], shade)
    check(`blurring: not asked about a photo that is kept out (${out.reason})`, out.list === 'kept' && searched.length === 0 && !(out.blurs as Blur[])?.length, out)
  }
}

// ── The two e-mails ──
{
  const sent: { to: unknown; subject: string; text: string }[] = []
  payload.sendEmail = async mail => { sent.push(mail as never) }
  process.env.ALERT_EMAILS = 'office@example.com'
  const n = await project('점검 타')
  const morning = (day: number) => new Date(`2027-06-0${day}T08:05:00+09:00`)
  const turn = async (day: number) => { await work(payload, await payload.findGlobal({ slug: 'agent-state' }), { flow, ask, find, now: morning(day) }); return sent.splice(0) }
  await payload.updateGlobal({ slug: 'agent-state', data: { startedAt: morning(1).toISOString(), lastSummaryAt: null } })
  state.addPost(n.projectId, await pictures(3))
  const veryFirst = await turn(1), then = (await rows(n.projectId)).map(r => r.lookedAt)
  const [second, ...more] = await turn(2)
  check('daily e-mail: says how many new photos there are, those of the very first round too, with a link and no names', veryFirst.length === 0 && then.length === 3 && then.every(at => at === morning(1).toISOString()) && more.length === 0 && second?.subject === '[네이처하우징] 홈페이지에 쓸 만한 새 사진 3장' && /incoming-photos/.test(second.text) && !/점검|고객/.test(second.text), second)
  check('daily e-mail: the same photos are not counted again the next morning', (await turn(3)).length === 0)
  state.addPost(n.projectId, await pictures(1))
  payload.sendEmail = async () => { throw new Error('the mail server is down') }
  await turn(4)
  payload.sendEmail = async mail => { sent.push(mail as never) }
  check('daily e-mail: one that could not be sent is sent later', (await turn(4))[0]?.subject.includes(' 1장'))
  check('the e-mail that it has stopped', await mailAlarm(payload) && sent.length === 1 && /하루 넘게/.test(sent[0].subject), sent)
}

check('플로우 only ever got GET requests', state.requests.every(r => r.startsWith('GET ')))
void staff
standin.close()
console.log(failed ? `${failed} FAILED` : 'ALL PASS')
process.exit(failed ? 1 : 0)
