// The first thing to run once there is a 플로우 key: is the real 플로우 the way its documentation says? It only reads, saves
// nothing, and prints counts, never a title, a name, a text or an address. Anything this program can't read ends it with
// the name of the field. Takes about a minute.
// Usage (with FLOW_API_KEY set):  npm run check-flow
// To try it on the stand-in, start tools/flow_standin.mjs and also set FLOW_URL to its address and FLOW_API_KEY=standin-key.
import sharp from 'sharp'

import { isHeic } from '../src/agent/copies'
import { companyFlow, FlowError, type FlowPhoto, type FlowPost } from '../src/agent/flow'

const PROJECTS = 5, POSTS = 10   // of each project
if (!process.env.FLOW_API_KEY) { console.error('FLOW_API_KEY is not set'); process.exit(2) }
const flow = companyFlow()

const order = (posts: FlowPost[]) => {
  const times = posts.map(p => p.at.getTime()), falls = times.every((t, i) => !i || t <= times[i - 1]), rises = times.every((t, i) => !i || t >= times[i - 1])
  return falls && rises ? 'too few to tell' : falls ? 'newest first' : rises ? 'oldest first' : 'MIXED (a pinned post? round.ts would then miss posts between full rounds)'
}

try {
  const projects = await flow.projects()
  console.log(`projects this key can read: ${projects.length} (${projects.filter(p => !p.title).length} without a title)`)
  let sample: { postId: string; photo: FlowPhoto } | undefined
  const kinds: Record<string, number> = {}
  for (const [i, { projectId }] of projects.slice(0, PROJECTS).entries()) {
    try {
      const { posts, next } = await flow.posts(projectId)
      const second = next === null ? null : (await flow.posts(projectId, next)).posts
      const repeated = second?.filter(p => posts.some(q => q.postId === p.postId)).length
      const future = posts.filter(p => p.at.getTime() > Date.now() + 60_000).length
      let own = 0, all = 0
      for (const { postId } of posts.slice(0, POSTS)) {
        own += (await flow.photos(postId, false)).length
        const photos = await flow.photos(postId, true)
        all += photos.length
        for (const p of photos) { const kind = p.name.split('.').pop()!.toLowerCase(); kinds[kind] = (kinds[kind] ?? 0) + 1 }
        if (photos.length) sample ??= { postId, photo: photos[0] }
      }
      console.log(`project ${i + 1}: ${posts.length} posts on the first page, ${order([...posts, ...second ?? []])}; second page: ${second ? `${second.length} posts, ${repeated} of them repeated` : 'none'}; ${future} dated in the future (a wrong time zone?)`)
      console.log(`  first ${Math.min(posts.length, POSTS)} posts: ${own} photos in the posts, ${all - own} in their comments${all === own ? ' (or this key may not read comments)' : ''}`)
    } catch (error) {
      if (!(error instanceof FlowError) || error.kind !== 'gone') throw error
      console.log(`project ${i + 1}: not open to this key`)
    }
  }
  console.log(`kinds of photo: ${Object.entries(kinds).map(([kind, n]) => `${kind} ${n}`).join(', ') || 'none'}`)

  if (sample) {
    const { postId, photo } = sample, once = await flow.download(photo.url)
    const again = (await flow.photos(postId, true)).find(p => p.attachId === photo.attachId)
    const twice = again && await flow.download(again.url)
    const { width, height } = isHeic(once) ? { width: 'HEIC', height: '' } : await sharp(once).metadata()
    console.log(`one photo: ${width}×${height}, ${once.length === photo.size ? 'the size 플로우 says' : `${once.length} bytes where 플로우 says ${photo.size} (reduced?)`}`)
    // approve.ts refuses a file that isn't byte for byte the one that was looked at.
    console.log(`  the same number and file when asked again: ${twice?.equals(once) ? 'yes' : 'NO: nothing could be approved'}`)
    console.log(`  its first address after the post was read again: ${await flow.download(photo.url).then(() => 'still works', () => 'has ended (expected)')}`)
  }
  console.log('Everything asked for could be read.')
} catch (error) {
  console.error(error instanceof FlowError ? `Stopped. ${error.message}` : error)
  process.exitCode = 1
}
