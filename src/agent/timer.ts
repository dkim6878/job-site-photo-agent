import { getPayload } from 'payload'

import type { AgentState } from '../payload-types'
import { companyFlow } from './flow'
import { asker } from './look'
import { mailAlarm, mailSummary } from './mail'
import { runRound } from './round'
import { AGENT } from './settings'

// When the photo agent works: a round every ten minutes, a full one each night, a summary e-mail each morning, and an
// e-mail when it has stopped working. Started from src/instrumentation.ts.

const FIRST = 30_000, EVERY = 10 * 60_000, DAY = 24 * 3600_000
type State = Partial<Pick<AgentState, 'startedAt' | 'lastRoundAt' | 'lastFullAt' | 'lastSummaryAt' | 'lastAlarmAt'>>

/** The last time it was this o'clock in Korea. */
function lastTime(hour: number, now: Date): number {
  const today = Date.parse(`${new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10)}T00:00:00+09:00`) + hour * 3600_000
  return today > now.getTime() ? today - DAY : today
}

export function due(state: State, now: Date): { full: boolean; summary: boolean; alarm: boolean } {
  const time = (at?: string | null) => (at ? Date.parse(at) : null)
  const summary = time(state.lastSummaryAt) ?? time(state.startedAt), worked = time(state.lastRoundAt) ?? time(state.startedAt), told = time(state.lastAlarmAt)
  return {
    full: (time(state.lastFullAt) ?? 0) < lastTime(2, now),
    summary: summary !== null && summary < lastTime(8, now),
    alarm: worked !== null && now.getTime() - worked > DAY && (told === null || now.getTime() - told >= DAY),
  }
}

export async function startAgent(): Promise<void> {
  const { default: config } = await import('@payload-config')
  let running = false, first = true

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
    try {
      await runRound(payload, { flow: companyFlow(), ask: asker(AGENT.model), full: due(state, now).full })
      if (due(state, now).summary && await mailSummary(payload, new Date(state.lastSummaryAt ?? state.startedAt!))) await remember({ lastSummaryAt: now.toISOString() })
    } finally {
      running = false
    }
  }
  const safely = () => void tick().catch(error => console.error('사진 정리:', error))
  setTimeout(() => { safely(); setInterval(safely, EVERY) }, FIRST)
}
