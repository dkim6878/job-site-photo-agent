import type { Model } from './look'

// The model, and which of its answers the accuracy test showed can be relied on (scripts/score-agent.ts; the results are
// in README.md). Scored on 2026-12-26; all three models passed and failed the same marks.
export const AGENT: { model: Model; candidates: boolean; warnings: boolean; stages: boolean } = {
  model: 'claude-sonnet-5-6',   // Minseo's pick, 2026-12-26: as good as Opus on what is switched on, for about 60% of the price
  candidates: true,   // false: no 홈페이지 후보 list; everything waits in 확인 필요
  warnings: false,    // false: the screen says staff must check for faces, plates, addresses and paperwork themselves. Not tested
  stages: false,      // false: 공정 단계 is left empty for staff. The best model got 70% right and this one 66%; the mark was 85%
}

export type Trust = Pick<typeof AGENT, 'candidates' | 'warnings' | 'stages'>
