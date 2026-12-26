import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, beforeEach, test } from 'node:test'

import { startFlow } from '../../tools/flow_standin.mjs'
import { companyFlow, flowClient, FlowError, type Flow } from './flow'

let standin: Awaited<ReturnType<typeof startFlow>>, flow: Flow
before(async () => { standin = await startFlow(); flow = flowClient('standin-key', standin.url) })
beforeEach(() => { standin.state.mode = 'ok' })
after(() => standin.close())

const photo = (name: string) => ({ name, bytes: Buffer.from(name) })
const kind = (expected: string) => (error: unknown) => error instanceof FlowError && error.kind === expected

test('lists the projects', async () => {
  assert.deepEqual(await flow.projects(), [{ projectId: '101', title: '시험 현장 가' }, { projectId: '102', title: '시험 현장 나' }])
})

test('reads every page of a long project, newest first, in Korean time', async () => {
  const first = new Date('2026-05-09T00:30:00Z')
  for (let i = 0; i < 230; i++) standin.state.addPost('102', [], { at: new Date(first.getTime() + i * 60_000) })
  const ids = new Set<string>()
  let last: Date | undefined
  for (let cursor: number | null = 0; cursor !== null;) {
    const page = await flow.posts('102', cursor)
    for (const post of page.posts) { ids.add(post.postId); last = post.at }
    cursor = page.next
  }
  assert.equal(ids.size, 230)
  assert.equal(last?.toISOString(), first.toISOString())
})

test("finds a post's photos, also those sent as files, and leaves other files out", async () => {
  const post = standin.state.addPost('101', [photo('a.jpg'), photo('b.jpg')], { files: [photo('c.HEIC'), photo('plan.pdf'), photo('clip.mp4')] })
  post.files.push(post.images[0])   // the same photo in both lists
  const found = await flow.photos(post.postId, false)
  assert.deepEqual(found.map(p => p.name), ['a.jpg', 'b.jpg', 'c.HEIC'])
  assert.equal(found[0].attachId, post.images[0])
  assert.equal((await flow.download((await flow.photos(post.postId, false))[2].url)).toString(), 'c.HEIC')
})

test('finds photos in comments and replies, past the ten replies a comment comes with', async () => {
  const post = standin.state.addPost('101', [photo('a.jpg')])
  const at = new Date('2026-05-09T00:30:00Z'), repliedAt = new Date('2026-05-10T00:30:00Z')
  standin.state.addComment(post, [photo('b.jpg')], { at, repliedAt, replies: Array.from({ length: 13 }, (_, i) => [photo(`r${i}.jpg`)]) })
  assert.equal((await flow.photos(post.postId, false)).length, 1)
  const all = await flow.photos(post.postId, true)
  assert.equal(all.length, 1 + 1 + 13)
  assert.deepEqual([all[1].at, all[2].at], [at, repliedAt], 'a reply has its own time')
})

test("a post's own photos are found when its comments are closed to us", async () => {
  const post = standin.state.addPost('101', [photo('a.jpg')])
  standin.state.closedComments.add(post.postId)
  assert.deepEqual((await flow.photos(post.postId, true)).map(p => p.name), ['a.jpg'])
})

test('one comment whose replies are closed to us does not hide the others', async () => {
  const post = standin.state.addPost('101', [photo('a.jpg')])
  const closed = standin.state.addComment(post, [photo('b.jpg')], { replies: Array.from({ length: 12 }, (_, i) => [photo(`r${i}.jpg`)]) })
  standin.state.addComment(post, [photo('c.jpg')])
  standin.state.closedComments.add(closed.commentId)
  assert.deepEqual((await flow.photos(post.postId, true)).map(p => p.name), ['a.jpg', 'b.jpg', ...Array.from({ length: 10 }, (_, i) => `r${i}.jpg`), 'c.jpg'])
})

test('never follows 플로우 to another address with the key', async () => {
  const seen: unknown[] = []
  const elsewhere = http.createServer((req, res) => { seen.push(req.headers['x-flow-api-key']); res.end('{}') }).listen(0, '127.0.0.1')
  await new Promise(r => elsewhere.once('listening', r))
  const moved = http.createServer((_, res) => { res.writeHead(302, { Location: `http://127.0.0.1:${(elsewhere.address() as AddressInfo).port}/` }); res.end() }).listen(0, '127.0.0.1')
  await new Promise(r => moved.once('listening', r))
  await assert.rejects(flowClient('secret', `http://127.0.0.1:${(moved.address() as AddressInfo).port}`).projects(), kind('down'))
  assert.deepEqual(seen, [])
  elsewhere.close(); moved.close()
})

test('a request already in line also waits when the one before it is told to', async () => {
  const { state } = standin
  state.mode = 'busy'
  const line = flowClient('standin-key', standin.url, 200), sent = state.requests.length
  const [first, second] = await Promise.allSettled([line.projects(), line.projects()])
  assert.ok([first, second].every(r => r.status === 'rejected' && kind('busy')(r.reason)))
  assert.equal(state.requests.length, sent + 1)
})

test('says what went wrong', async () => {
  const { state } = standin
  state.mode = 'busy'
  const other = flowClient('standin-key', standin.url)
  await assert.rejects(other.projects(), e => kind('busy')(e) && (e as FlowError).waitMs === 7000)
  state.mode = 'ok'
  const sent = state.requests.length
  await assert.rejects(other.projects(), kind('busy'), 'waits as long as 플로우 asked')
  assert.equal(state.requests.length, sent)
  for (const [mode, expected] of [['down', 'down'], ['drop', 'down'], ['badKey', 'refused']]) {
    state.mode = mode
    await assert.rejects(flow.projects(), kind(expected), mode)
  }
  state.mode = 'ok'
  await assert.rejects(flow.posts('999'), kind('gone'))
  await assert.rejects(flowClient('standin-key', 'http://127.0.0.1:9').projects(), kind('down'))
})

test('a photo that is gone, a sign-in page in its place and an old address are told apart', async () => {
  const { state } = standin
  const post = state.addPost('101', [photo('a.jpg'), photo('b.jpg')])
  const [a, b] = await flow.photos(post.postId, false)
  state.mode = 'login'
  await assert.rejects(flow.download(a.url), kind('shape'))
  state.mode = 'ok'
  await flow.photos(post.postId, false)
  await assert.rejects(flow.download(a.url), kind('refused'))
  state.files.delete(b.attachId)
  await assert.rejects(flow.download(b.url), kind('gone'))
})

test('downloads only over https (or from the stand-in), and never more than 40 MB', async () => {
  await assert.rejects(flow.download('http://example.com/a.jpg'), kind('shape'))
  await assert.rejects(flow.download('file:///etc/passwd'), kind('shape'))
  const post = standin.state.addPost('101', [{ name: 'big.jpg', bytes: Buffer.alloc(41 * 1024 * 1024) }])
  const [big] = await flow.photos(post.postId, false)
  await assert.rejects(flow.download(big.url), kind('big'))
})

test('an answer in another shape is an error, not an empty one', async () => {
  let body: unknown
  const server = http.createServer((_, res) => res.end(typeof body === 'string' ? body : JSON.stringify(body))).listen(0, '127.0.0.1')
  await new Promise(r => server.once('listening', r))
  const odd = flowClient('k', `http://127.0.0.1:${(server.address() as AddressInfo).port}`)
  const data = (d: object) => ({ response: { success: true, code: 200, data: d } })
  const image = { attachId: '1', fileName: 'a.jpg', attachUrl: 'https://example.com/a' }, whole = { registeredDateTime: '20260509093000', imageAttachments: [image], attachments: [] }
  body = data(whole)
  assert.equal((await odd.photos('1', false)).length, 1)
  for (body of ['<html>', {}, data({}), { response: { ...data(whole).response, success: false } }, ...Object.keys(whole).map(k => data({ ...whole, [k]: undefined })), ...Object.keys(image).map(k => data({ ...whole, imageAttachments: [{ ...image, [k]: undefined }] }))])
    await assert.rejects(odd.photos('1', false), kind('shape'), JSON.stringify(body))
  body = data({ posts: [], hasNext: true, lastCursor: 0 })
  await assert.rejects(odd.posts('1', 0), kind('shape'), 'a next page that is not further on would never end')
  const post = { postId: '1', registeredDateTime: '20260509093000' }
  body = data({ posts: [post], hasNext: false, lastCursor: -1 })
  assert.equal((await odd.posts('1')).posts[0].at.toISOString(), '2026-05-09T00:30:00.000Z')
  for (body of [data({ posts: [post] }), data({ posts: [post], hasNext: 'N' }), ...['2026-05-09 09:30:00', '202605090930', '20261399093000'].map(registeredDateTime => data({ posts: [{ ...post, registeredDateTime }], hasNext: false }))])
    await assert.rejects(odd.posts('1'), kind('shape'), JSON.stringify(body))
  body = { response: { success: false, code: 401, error: { code: 'UNAUTHORIZED_ERROR' } } }
  await assert.rejects(odd.projects(), kind('refused'), 'an error sent with status 200')
  body = { response: { success: false, code: 500 } }
  await assert.rejects(odd.projects(), kind('down'), 'an outage sent with status 200')
  server.close()
})

test('two copies of this file keep one pace, and each knows its own errors', async () => {
  Object.assign(process.env, { FLOW_API_KEY: 'standin-key', FLOW_URL: standin.url })
  const other: typeof import('./flow') = await import(`./flow?${'copy'}`)
  assert.notEqual(other.FlowError, FlowError)
  standin.state.mode = 'busy'
  await assert.rejects(companyFlow().projects(), kind('busy'))
  standin.state.mode = 'ok'
  const sent = standin.state.requests.length
  await assert.rejects(other.companyFlow().projects(), e => e instanceof other.FlowError && e.kind === 'busy')
  assert.equal(standin.state.requests.length, sent)
})

test('only ever sent GET requests', () => {
  assert.ok(standin.state.requests.length > 20)
  assert.deepEqual(standin.state.requests.filter(r => !r.startsWith('GET ')), [])
})
