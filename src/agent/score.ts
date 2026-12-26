import { createHash } from 'node:crypto'

import type { StageValue } from '../stages'
import type { Look } from './look'
import { type List, sortPhoto } from './rules'
import { AGENT } from './settings'

// How the accuracy test is scored (scripts/score-agent.ts), with the pass marks in README.md.

export type Truth = 'finished' | 'progress' | 'render' | StageValue
export type Score = {
  calledFinished: { wrong: number; of: number; pass: boolean }   // in-progress photos
  stagesCalledFinished: { wrong: number; of: number; in: Record<string, number> }   // the old website's photos, by the stage it filed them under
  stages: { right: number; of: number; unsure: number; pass: boolean }
  finishedFound: { right: number; of: number; calledProgress: number }
  rendersCaught: { right: number; of: number }   // 3D renders said not to be a photo of the building
  warned: number   // photos said to show a face, plate, address or paperwork; nobody labelled which really do
  declined: number
  lists: Record<'progress' | 'finished' | 'render' | 'stages', Record<List, number>>   // where each would end up, in a finished site
}

/** 20 photos (or `first`) to improve the instructions with and the next 80 for the score: always the same ones for the
 *  same photos. `practised`: a photo that was in the practice under another number, so it can't be scored. */
export function split(ids: string[], first = 20, practised = (_id: string) => false): { tune: string[]; score: string[] } {
  const hash = (id: string) => createHash('sha256').update(id).digest('hex')
  const sorted = [...ids].sort((a, b) => (hash(a) < hash(b) ? -1 : 1))
  return { tune: sorted.slice(0, first), score: sorted.slice(first).filter(id => !practised(id)).slice(0, 80) }
}

export function score(photos: { truth: Truth; look: Look | null }[]): Score {
  const of = (truth: Truth) => photos.filter(p => p.truth === truth)
  const count = (list: typeof photos, test: (look: Look) => boolean) => list.filter(p => p.look && test(p.look)).length
  const progress = of('progress'), finished = of('finished'), renders = of('render')
  const staged = photos.filter(p => !['progress', 'finished', 'render'].includes(p.truth))

  const wrong = count(progress, l => l.finished === 'finished'), answered = count(progress, () => true)
  const right = staged.filter(p => p.look?.stage === p.truth).length
  const unsure = staged.filter(p => !p.look || p.look.stage === 'unsure').length
  const early = staged.filter(p => p.look?.finished === 'finished')
  const lists = (some: typeof photos) => {
    const out: Record<List, number> = { candidate: 0, check: 0, kept: 0 }
    for (const p of some) out[sortPhoto(p.look, { siteDone: true, byPerson: false }, AGENT).list]++
    return out
  }
  return {
    calledFinished: { wrong, of: answered, pass: answered > 0 && wrong * 80 <= answered },
    stagesCalledFinished: { wrong: early.length, of: staged.length, in: early.reduce<Record<string, number>>((all, p) => ({ ...all, [p.truth]: (all[p.truth] ?? 0) + 1 }), {}) },
    stages: { right, of: staged.length, unsure, pass: right > 0 && right * 100 >= (staged.length - unsure) * 85 },
    finishedFound: { right: count(finished, l => l.finished === 'finished'), of: finished.length, calledProgress: count(finished, l => l.finished === 'progress') },
    rendersCaught: { right: count(renders, l => l.building === 'no'), of: renders.length },
    warned: count([...progress, ...finished], l => l.warnings.length > 0),
    declined: photos.filter(p => !p.look).length,
    lists: { progress: lists(progress), finished: lists(finished), render: lists(renders), stages: lists(staged) },
  }
}
