import type { Blur } from './agent/edits'
import type { StageValue } from './stages'

// The admin generates this file. Here it is cut down to the one type that the parts running on their own need.
export interface IncomingPhoto {
  list?: 'waiting' | 'check' | 'candidate' | 'kept' | 'used' | 'skipped' | 'old' | 'same'
  building?: 'yes' | 'no' | 'unsure' | null
  finished?: 'finished' | 'progress' | 'unsure' | null
  shows?: '외관' | '거실·주방' | '방' | '욕실' | '그 밖의 실내' | 'unsure' | null
  stage?: StageValue | 'unsure' | 'none' | null
  warnings?: ('face' | 'plate' | 'address' | 'paperwork')[] | null
  clear?: 'yes' | 'no' | null
  blurs?: Blur[] | null
  tilt?: number | null
}
