// Work that must be done one at a time. Each queue is kept on globalThis because the agent's timer and the web pages can
// each load their own copy of this file.
const queues = ((globalThis as { nhQueues?: Record<string, Promise<unknown>> }).nhQueues ??= {})

export function oneAtATime<T>(queue: string, work: () => Promise<T>): Promise<T> {
  const mine = (queues[queue] ?? Promise.resolve()).then(work)
  queues[queue] = mine.catch(() => {})
  return mine
}

/** For everything that changes 들어온 사진 or the 플로우 projects they come from, by staff or by the agent: what one has
 *  read is then still so when it saves. Taken before the database is used. Waiting inside it kept every connection
 *  busy, and the one being waited for couldn't get the one it needed to finish. Never take it twice: work done in a
 *  turn (hooks too) is already in it. And nothing slow in it, such as 플로우 or the AI.
 *  shortcut: holds within one running program; a second copy of the admin on the same database needs a lock there. */
export const photoTurn = <T>(work: () => Promise<T>) => oneAtATime('photos', work)
