import { getPayload, type Payload } from 'payload'

import type { AgentState } from '../payload-types'
import { companyFlow, type Flow } from './flow'
import { asker, type Asker, finder, type Finder } from './look'
import { mailAlarm, mailSummary } from './mail'
import { runRound } from './round'
import { AGENT } from './settings'

// When the photo agent works: a round every ten minutes, a full one each night, a summary e-mail each morning, and an
// e-mail when it has stopped working. Started from src/instrumentation.ts.

export const FIRST = 30_000
const EVERY = 10 * 60_000, DAY = 24 * 3600_000
/** `triedFullAt`: when a full round last began, finished or not. Kept in memory only. */
type State = Partial<Pick<AgentState, 'startedAt' | 'lastRoundAt' | 'lastFullAt' | 'lastSummaryAt' | 'lastAlarmAt'>> & { triedFullAt?: string }

/** The last time it was this o'clock in Korea. */
function lastTime(hour: number, now: Date): number {
  const today = Date.parse(`${new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10)}T00:00:00+09:00`) + hour * 3600_000
  return today > now.getTime() ? today - DAY : today
}

export function due(state: State, now: Date): { full: boolean; summary: boolean; alarm: boolean } {
  const time = (at?: string | null) => (at ? Date.parse(at) : null)
  const started = time(state.startedAt), full = time(state.lastFullAt), tried = time(state.triedFullAt), told = time(state.lastAlarmAt)
  const summary = time(state.lastSummaryAt) ?? started
  const over = (at: number | null, long: number) => at !== null && now.getTime() - at > long
  return {
    // One that failed is tried again six hours later, not every ten minutes: it reads everything.
    full: (full ?? 0) < lastTime(2, now) && (tried === null || over(tried, DAY / 4)),
    summary: summary !== null && summary < lastTime(8, now),
    // Ordinary rounds can go well while the nightly one keeps failing, and photos in comments then never arrive.
    alarm: (over(time(state.lastRoundAt) ?? started, DAY) || over(full ?? started, 2 * DAY)) && (told === null || now.getTime() - told >= DAY),
  }
}

/** One turn: a round, and the morning's summary once it is due. */
export async function work(payload: Payload, state: State, { flow, ask, find, now }: { flow: Flow; ask: Asker; find: Finder; now: Date }): Promise<void> {
  const { full, summary } = due(state, now)
  await runRound(payload, { flow, ask, find, full, now })   // the same `now`: what this round sorts belongs to today's summary, not also to tomorrow's
  const since = state.lastSummaryAt ? Date.parse(state.lastSummaryAt) : Date.parse(state.startedAt!) - 1   // the very first round is at startedAt itself
  if (summary && await mailSummary(payload, new Date(since))) await payload.updateGlobal({ slug: 'agent-state', data: { lastSummaryAt: now.toISOString() } })
}

export async function startAgent(): Promise<void> {
  const { default: config } = await import('@payload-config')
  let running = false, first = true, triedFullAt: string | undefined

  const tick = async () => {
    const payload = await getPayload({ config })
    const remember = (data: State) => payload.updateGlobal({ slug: 'agent-state', data })
    const now = new Date()
    let state: State = await payload.findGlobal({ slug: 'agent-state' })
    if (!state.startedAt) state = await remember({ startedAt: now.toISOString() })
    // Before the check below, so a round that hangs is noticed too. Not the first time: after the server has been off
    // for a day, the round that follows may well work.
    if (!first && due(state, now).alarm && await mailAlarm(payload)) await remember({ lastAlarmAt: now.toISOString() })
    first = false
    if (running) return
    running = true
    state = { ...state, triedFullAt }
    if (due(state, now).full) triedFullAt = now.toISOString()
    try {
      await work(payload, state, { flow: companyFlow(), ask: asker(AGENT.model), find: finder(AGENT.model), now })
    } finally {
      running = false
    }
  }
  const safely = () => void tick().catch(error => console.error('사진 정리:', error))
  setTimeout(() => { safely(); setInterval(safely, EVERY) }, FIRST)
}
