// The build stages of the old website's 현장 pages, in its order (site/src/content/site-rows.ts has the same list).
export const STAGES = [
  ['foundation', '기초'], ['framing', '골조'], ['windows', '창호'], ['exterior', '외장'], ['insulation', '단열'], ['roof', '지붕'],
  ['interior', '내장'], ['tile', '타일·도기'], ['finish', '도배·마루'], ['lighting', '조명·가구'], ['cleanup', '마무리·청소'],
] as const

/** The 분류 of a finished photo (collections/Media.ts), and what the photo agent asks the AI to choose from. */
export const ROOMS = ['외관', '거실·주방', '방', '욕실', '그 밖의 실내'] as const

export type StageValue = (typeof STAGES)[number][0]
