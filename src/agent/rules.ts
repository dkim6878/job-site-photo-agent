import type { IncomingPhoto } from '../payload-types'
import { ROOMS, STAGES, type StageValue } from '../stages'
import type { Blur, Edits } from './edits'
import type { Look } from './look'
import type { Trust } from './settings'

// What happens to a photo after the AI has answered. All of it is decided here, by code, in a fixed order:
// nothing is read or written.

export type List = 'check' | 'candidate' | 'kept'   // 확인 필요, 홈페이지 후보, 보관

export const WARNING_LABELS: Record<Look['warnings'][number], string> = { face: '얼굴', plate: '차량 번호', address: '주소', paperwork: '서류' }

/** Whether a photo is worth a closer look for things to blur, and straightening. Papers aren't blurred: there is no
 *  telling what else on them is private. */
export const couldBeUsed = (look: Look) => look.building !== 'no' && look.clear && !look.warnings.includes('paperwork')

/** The answer once `blurs` have been made: what was seen and is now blurred is no longer a reason to keep the photo out.
 *  Something seen that no box was given for still is. */
export const afterBlurring = (look: Look, blurs: Blur[]): Look => ({ ...look, warnings: look.warnings.filter(w => !blurs.some(b => b.what === w)) })

export const editsOf = (photo: Partial<IncomingPhoto>): Edits => ({ blurs: (photo.blurs ?? []) as Blur[], tilt: photo.tilt ?? 0 })

/** What was done to a photo, for its tile: 얼굴, 주소 가림 · 기울기 바로잡음. */
export function editsInWords(photo: Partial<IncomingPhoto>): string {
  const { blurs, tilt } = editsOf(photo), what = [...new Set(blurs.map(b => WARNING_LABELS[b.what]))]
  return [what.length && `${what.join(', ')} 가림`, tilt && '기울기 바로잡음'].filter(Boolean).join(' · ')
}

export function sortPhoto(look: Look | null, at: { siteDone: boolean; byPerson: boolean }, trust: Trust): { list: List; reason: string } {
  if (!look) return { list: 'check', reason: 'AI가 답하지 못함' }
  if (look.building === 'no') return { list: 'kept', reason: '건물 사진이 아님' }
  if (look.warnings.length) {
    const seen = look.warnings.map(w => WARNING_LABELS[w]).join(', ')
    return { list: 'kept', reason: `${seen}${seen.endsWith('얼굴') ? '이' : '가'} 보임` }
  }

  const finished = look.finished === 'finished'
  // The room isn't used for a photo in progress, nor the stage for a finished one.
  const tag = finished ? look.shows === 'unsure' : trust.stages && (look.stage === 'unsure' || look.stage === 'none')
  if (look.building === 'unsure' || look.finished === 'unsure' || tag) return { list: 'check', reason: 'AI가 확신하지 못함' }
  // The website shows every room photo in its 완공 row, so a half-finished room called finished would show there.
  if (finished && !at.siteDone && !at.byPerson) return { list: 'check', reason: '공사 중인 현장인데 완공으로 보임' }
  if (!look.clear) return { list: 'kept', reason: '흐리거나 어두움' }
  return { list: trust.candidates ? 'candidate' : 'check', reason: '' }
}

/** A 들어온 사진 entry's answers, and back (its 또렷한가요 is a 예/아니요 menu). A stage that can't be relied on is left empty. */
export const answersOf = (look: Look, trust: Trust) => ({ ...look, stage: trust.stages ? look.stage : null, clear: look.clear ? 'yes' as const : 'no' as const })
export const lookOf = (photo: Partial<IncomingPhoto>): Look => ({
  building: photo.building ?? 'unsure', finished: photo.finished ?? 'unsure', shows: photo.shows ?? 'unsure', stage: photo.stage ?? 'unsure',
  warnings: photo.warnings ?? [], clear: photo.clear !== 'no',
})

/** Whether a photo as listed can go into a site's draft. With the 홈페이지 후보 list off, those that would have been in it
 *  wait in 확인 필요 with no reason given. */
export const canApprove = ({ list, reason }: { list: string; reason?: string | null }, trust: Trust) =>
  list === 'candidate' || (!trust.candidates && list === 'check' && !reason)

/** What a photo shows, in a few words: 완공 · 욕실, or 공사 과정 · 타일·도기. */
export function inWords(photo: Partial<IncomingPhoto>): string {
  if (!photo.building) return '아직 살펴보지 못함'
  if (photo.building === 'no') return ''   // the reason beside it says so
  if (photo.finished === 'finished') return `완공 · ${!photo.shows || photo.shows === 'unsure' ? '어디인지 모름' : photo.shows}`
  if (photo.finished === 'progress') return `공사 과정 · ${STAGES.find(([value]) => value === photo.stage)?.[1] ?? '단계 모름'}`
  return '완공인지 모름'
}

/** What a photo shows as one choice, for the menu on its tile: 「완공 · 욕실」 is finished:욕실, 「공사 과정 · 골조」 progress:framing. */
export const CHOICES: readonly (readonly [string, string])[] = [
  ...ROOMS.map(room => [`finished:${room}`, `완공 · ${room}`] as const),
  ...STAGES.map(([value, label]) => [`progress:${value}`, `공사 과정 · ${label}`] as const),
  ['progress:unsure', '공사 과정 · 단계 모름'],
]
/** Its choice now, or '' while it waits for a person: then even picking what the AI said is an answer. */
export function choiceOf({ list, finished, shows, stage }: Partial<IncomingPhoto>): string {
  if (list === 'check') return ''
  const choice = finished === 'finished' ? `finished:${shows}` : `progress:${stage && stage !== 'none' ? stage : 'unsure'}`
  return CHOICES.some(([value]) => value === choice) ? choice : ''
}
export function answersFor(choice: string): Partial<IncomingPhoto> {
  const [finished, what] = choice.split(':')
  return { building: 'yes', ...(finished === 'finished' ? { finished, shows: what as Look['shows'] } : { finished: 'progress', stage: what as Look['stage'] }) }
}

/** 분류 and 공정 단계 for 사진 보관함. */
export function tagsOf(look: Look): { area: string; stage: StageValue | null } {
  if (look.finished === 'finished') return { area: look.shows, stage: null }
  return { area: '공사 과정', stage: look.stage === 'unsure' || look.stage === 'none' ? null : look.stage }
}

/** The site whose name has the most words in a 플로우 project's title, or null when none has or two are as good. */
export function suggestSite(title: string, sites: { id: string; name: string }[]): string | null {
  const scored = sites
    .map(({ id, name }) => ({ id, hits: name.split(/\s+/).filter(word => word.length > 1 && title.includes(word)).length }))
    .sort((a, b) => b.hits - a.hits)
  return scored[0]?.hits && scored[0].hits > (scored[1]?.hits ?? 0) ? scored[0].id : null
}
