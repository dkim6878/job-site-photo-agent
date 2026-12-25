import { createHash } from 'node:crypto'

import type { StageValue } from '../stages'
import type { Look } from './look'

// How the accuracy test is scored (scripts/score-agent.ts), with the pass marks in README.md.

export type Truth = 'finished' | 'progress' | 'render' | StageValue
export type Score = {
  calledFinished: { wrong: number; of: number; pass: boolean }   // in-progress photos
  stages: { right: number; of: number; unsure: number; pass: boolean }
  finishedFound: { right: number; of: number }
  rendersCaught: { right: number; of: number }   // 3D renders said not to be a photo of the building
  warned: number   // photos said to show a face, plate, address or paperwork; nobody labelled which really do
  declined: number
}

/** 20 photos (or `first`) to improve the instructions with and the next 80 for the score: always the same ones for the same photos. */
export function split(ids: string[], first = 20): { tune: string[]; score: string[] } {
  const hash = (id: string) => createHash('sha256').update(id).digest('hex')
  const sorted = [...ids].sort((a, b) => (hash(a) < hash(b) ? -1 : 1))
  return { tune: sorted.slice(0, first), score: sorted.slice(first, first + 80) }
}

export function score(photos: { truth: Truth; look: Look | null }[]): Score {
  const of = (truth: Truth) => photos.filter(p => p.truth === truth)
  const count = (list: typeof photos, test: (look: Look) => boolean) => list.filter(p => p.look && test(p.look)).length
  const progress = of('progress'), finished = of('finished'), renders = of('render')
  const staged = photos.filter(p => !['progress', 'finished', 'render'].includes(p.truth))

  const wrong = count(progress, l => l.finished === 'finished')
  const right = staged.filter(p => p.look?.stage === p.truth).length
  const unsure = staged.filter(p => !p.look || p.look.stage === 'unsure').length
  return {
    calledFinished: { wrong, of: progress.length, pass: progress.length > 0 && wrong * 80 <= progress.length },
    stages: { right, of: staged.length, unsure, pass: right > 0 && right * 100 >= (staged.length - unsure) * 85 },
    finishedFound: { right: count(finished, l => l.finished === 'finished'), of: finished.length },
    rendersCaught: { right: count(renders, l => l.building === 'no'), of: renders.length },
    warned: count([...progress, ...finished], l => l.warnings.length > 0),
    declined: photos.filter(p => !p.look).length,
  }
}
