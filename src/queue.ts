// Work that must be done one at a time. Each queue is kept on globalThis because the agent's timer and the web pages can
// each load their own copy of this file.
const queues = ((globalThis as { nhQueues?: Record<string, Promise<unknown>> }).nhQueues ??= {})

export function oneAtATime<T>(queue: string, work: () => Promise<T>): Promise<T> {
  const mine = (queues[queue] ?? Promise.resolve()).then(work)
  queues[queue] = mine.catch(() => {})
  return mine
}
