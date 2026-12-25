// Reading photos out of 플로우. This is the only file that knows 플로우's format (api.flow.team/docs, read 2026-12-25), and
// it only ever sends GET requests. An answer that doesn't look as documented is an error ('shape'), never "no photos":
// otherwise a change on 플로우's side would stop the agent without anyone noticing.
// Not checked against the real 플로우 yet. What the documentation leaves open is listed in tools/flow_standin.mjs.

export type FlowPhoto = { attachId: string; url: string; size: number; name: string; at: Date }
export type FlowPost = { postId: string; at: Date }
export type Flow = {
  projects(): Promise<{ projectId: string; title: string }[]>
  /** One page, newest first. `next` is the cursor of the page after it, or null. */
  posts(projectId: string, cursor?: number): Promise<{ posts: FlowPost[]; next: number | null }>
  photos(postId: string, withComments: boolean): Promise<FlowPhoto[]>
  download(url: string): Promise<Buffer>
}

/** busy: too many requests. refused: the key doesn't work. down: no answer. gone: deleted, or not open to this account.
 *  shape: an answer this file can't read. big: a photo over 40 MB. All but `gone` and `big` are about 플로우 as a whole,
 *  not one photo. */
export class FlowError extends Error {
  constructor(public kind: 'busy' | 'refused' | 'down' | 'gone' | 'shape' | 'big', message: string, public waitMs?: number) { super(`플로우 ${kind}: ${message}`) }
}

const MAX_BYTES = 40 * 1024 * 1024   // the admin's own limit for an upload
const IMAGE = /\.(jpe?g|png|webp|avif|hei[cf])$/i

type Item = Record<string, unknown>
const text = (item: Item, name: string): string => {
  const value = item[name]
  if (typeof value !== 'string' && typeof value !== 'number' || value === '') throw new FlowError('shape', `no ${name}`)
  return String(value)
}
const list = (data: Item, name: string): Item[] => {
  if (!Array.isArray(data[name])) throw new FlowError('shape', `no ${name}`)
  return data[name] as Item[]
}
/** 20260509093000, in Korean time. */
const time = (item: Item): Date => {
  const at = new Date(text(item, 'registeredDateTime').replace(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/, '$1-$2-$3T$4:$5:$6+09:00'))
  if (isNaN(at.getTime())) throw new FlowError('shape', 'registeredDateTime')
  return at
}
const nextCursor = (data: Item, cursor: number): number | null => {
  if (!data.hasNext) return null
  const next = Number(data.lastCursor)
  if (!(next > cursor)) throw new FlowError('shape', 'lastCursor')   // asking for the same page again would never end
  return next
}
const photo = (item: Item, at: Date): FlowPhoto =>
  ({ attachId: text(item, 'attachId'), url: text(item, 'attachUrl'), size: Number(item.fileSize) || 0, name: text(item, 'fileName'), at })

/** `free`: when the next request may go out. `closed`: after "too many requests", nothing is sent until the time 플로우
 *  asked for has passed. */
type Pace = { free: number; closed: number }

/** The company's 플로우 (FLOW_URL is only for the stand-in). The timer and the web pages each load their own copy of this
 *  file. They share the pace, so all requests together keep to 플로우's limit, but not the client: its errors would not be
 *  the FlowError the other copy knows. */
export const companyFlow = (): Flow =>
  flowClient(process.env.FLOW_API_KEY!, process.env.FLOW_URL || undefined, undefined, (globalThis as { nhFlowPace?: Pace }).nhFlowPace ??= { free: 0, closed: 0 })

/** `gapMs` between requests: 플로우 allows 1,000 reads a minute. */
export function flowClient(key: string, base = 'https://api.flow.team', gapMs = 100, pace: Pace = { free: 0, closed: 0 }): Flow {
  const busy = (waitMs: number) => { pace.closed = Date.now() + waitMs; return new FlowError('busy', '429', waitMs) }

  async function request(url: string, headers: Record<string, string>): Promise<Response> {
    const now = Date.now(), start = Math.max(now, pace.free)
    if (now < pace.closed) throw new FlowError('busy', 'still waiting', pace.closed - now)
    pace.free = start + gapMs
    if (start > now) await new Promise(resolve => setTimeout(resolve, start - now))
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(60_000) }).catch((error: Error) => { throw new FlowError('down', error.message) })
    if (res.status === 429) throw busy((Number(res.headers.get('retry-after')) || 60) * 1000)
    if (res.status === 404) throw new FlowError('gone', '404')
    if (res.status >= 500) throw new FlowError('down', String(res.status))
    return res
  }

  async function get(path: string): Promise<Item> {
    const res = await request(base + path, { 'x-flow-api-key': key, 'Content-Type': 'application/json' })
    if (res.status === 401) throw new FlowError('refused', '401')
    const body = await res.json().catch(() => null) as { response?: { success?: boolean; code?: number; data?: Item } } | null
    // One project this account can't open must not stop the others, so 403 is `gone` and not `refused`.
    const code = body?.response?.success === false ? Number(body.response.code) : res.status
    if (code === 401) throw new FlowError('refused', '401')
    if (code === 403 || code === 404) throw new FlowError('gone', String(code))
    if (code === 429) throw busy(60_000)
    if (code !== 200 || !body?.response?.data) throw new FlowError('shape', `${path.split('?')[0]} ${code}`)
    return body.response.data
  }

  /** Every item of a list that comes in pages. */
  async function all(path: string, name: string, from = 0): Promise<Item[]> {
    const items: Item[] = []
    for (let cursor: number | null = from; cursor !== null;) {
      const data = await get(`${path}?cursor=${cursor}&size=100&replyYn=Y`)
      items.push(...list(data, name))
      cursor = nextCursor(data, cursor)
    }
    return items
  }

  return {
    async projects() {
      return list(await get('/user/projects/participants'), 'projects').map(p => ({ projectId: text(p, 'projectId'), title: String(p.title ?? '') }))
    },

    async posts(projectId, cursor = 0) {
      const data = await get(`/user/posts/projects/${encodeURIComponent(projectId)}?cursor=${cursor}&pageSize=100`)
      return { posts: list(data, 'posts').map(p => ({ postId: text(p, 'postId'), at: time(p) })), next: nextCursor(data, cursor) }
    },

    async photos(postId, withComments) {
      const id = encodeURIComponent(postId)
      const post = await get(`/user/posts/${id}`), at = time(post)
      const images = (item: Item, when: Date) => list(item, 'attachments').map(a => photo(a, when)).filter(p => IMAGE.test(p.name))
      const found = [...list(post, 'imageAttachments').map(a => photo(a, at)), ...images(post, at)]
      if (withComments) {
        for (const comment of await all(`/user/comments/${id}`, 'comments')) {
          const when = time(comment)
          found.push(...images(comment, when))
          // A comment comes with its first ten replies; the rest are asked for on their own.
          const replies = comment.replyHasNext
            ? await all(`/user/comments/${id}/replies/${encodeURIComponent(text(comment, 'commentId'))}`, 'replies')
            : Array.isArray(comment.replies) ? comment.replies as Item[] : []
          for (const reply of replies) found.push(...images(reply, when))
        }
      }
      return [...new Map(found.map(p => [p.attachId, p])).values()]
    },

    async download(url) {
      if (!url.startsWith('https://') && !url.startsWith(`${base}/`)) throw new FlowError('shape', 'photo address')
      const res = await request(url, {})   // never with the key: the address may be on another server
      if (!res.ok) throw new FlowError('refused', `photo ${res.status}`)
      if (/text\/html|json/.test(res.headers.get('content-type') ?? '')) throw new FlowError('shape', 'a page instead of a photo')
      const parts: Uint8Array[] = []
      let bytes = 0
      try {
        for await (const part of (res.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
          bytes += part.length
          if (bytes > MAX_BYTES) break
          parts.push(part)
        }
      } catch (error) {
        throw new FlowError('down', (error as Error).message)
      }
      if (bytes > MAX_BYTES) throw new FlowError('big', 'over 40 MB')
      return Buffer.concat(parts)
    },
  }
}
