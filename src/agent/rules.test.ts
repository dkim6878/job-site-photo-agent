import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { Look } from './look'
import { afterBlurring, answersFor, answersOf, canApprove, CHOICES, choiceOf, couldBeUsed, editsInWords, inWords, lookOf, sortPhoto, suggestSite, tagsOf } from './rules'

const trust = { candidates: true, warnings: true, stages: true }
const bathroom: Look = { building: 'yes', finished: 'finished', shows: '욕실', stage: 'none', warnings: [], clear: true }
const tiling: Look = { ...bathroom, finished: 'progress', stage: 'tile' }
const ongoing = { siteDone: false, byPerson: false }, done = { siteDone: true, byPerson: false }

// In the design's order (「Sorting, by code」): an earlier rule wins over a later one.
for (const [what, look, at, switches, list, reason] of [
  ['no answer', null, done, {}, 'check', 'AI가 답하지 못함'],
  ['not a building, with a face', { ...bathroom, building: 'no', warnings: ['face'] }, done, {}, 'kept', '건물 사진이 아님'],
  ['a face, and unsure about the rest', { ...bathroom, finished: 'unsure', warnings: ['face'] }, done, {}, 'kept', '얼굴이 보임'],
  ['a plate and paperwork', { ...tiling, warnings: ['plate', 'paperwork'] }, ongoing, {}, 'kept', '차량 번호, 서류가 보임'],
  ['unsure if it is the building', { ...bathroom, building: 'unsure' }, done, {}, 'check', 'AI가 확신하지 못함'],
  ['unsure if finished', { ...bathroom, finished: 'unsure' }, done, {}, 'check', 'AI가 확신하지 못함'],
  ['finished, unsure which room', { ...bathroom, shows: 'unsure' }, done, {}, 'check', 'AI가 확신하지 못함'],
  ['in progress, unsure which room', { ...tiling, shows: 'unsure' }, ongoing, {}, 'candidate', ''],
  ['in progress, unsure which stage', { ...tiling, stage: 'unsure' }, ongoing, {}, 'check', 'AI가 확신하지 못함'],
  ['the same, when stages are left to staff', { ...tiling, stage: 'unsure' }, ongoing, { stages: false }, 'candidate', ''],
  ['in progress, but no stage given', { ...tiling, stage: 'none' }, ongoing, {}, 'check', 'AI가 확신하지 못함'],
  ['finished, site still being built', bathroom, ongoing, {}, 'check', '공사 중인 현장인데 완공으로 보임'],
  ['the same, corrected by a person', bathroom, { siteDone: false, byPerson: true }, {}, 'candidate', ''],
  ['finished but blurred', { ...bathroom, clear: false }, done, {}, 'kept', '흐리거나 어두움'],
  ['finished', bathroom, done, {}, 'candidate', ''],
  ['finished, when candidates are switched off', bathroom, done, { candidates: false }, 'check', ''],
  ['in progress', tiling, ongoing, {}, 'candidate', ''],
] as [string, Look | null, typeof done, object, string, string][]) {
  test(what, () => assert.deepEqual(sortPhoto(look, at, { ...trust, ...switches }), { list, reason }))
}

test('the tags a photo gets on the website', () => {
  assert.deepEqual(tagsOf(bathroom), { area: '욕실', stage: null })
  assert.deepEqual(tagsOf(tiling), { area: '공사 과정', stage: 'tile' })
})

test("with stages left to staff, the AI's is not filled in, and the one a person picks is used", () => {
  const saved = answersOf(tiling, { ...trust, stages: false })
  assert.equal(saved.stage, null)
  assert.equal(answersOf(tiling, trust).stage, 'tile')
  assert.deepEqual(tagsOf(lookOf(saved)), { area: '공사 과정', stage: null })
  assert.deepEqual(tagsOf(lookOf({ ...saved, stage: 'roof' })), { area: '공사 과정', stage: 'roof' })
})

test('the menu on a tile: every choice is what it says once saved, and one that waits for a person has none yet', () => {
  for (const [choice, label] of CHOICES) {
    const photo = { list: 'candidate' as const, ...answersFor(choice) }
    assert.equal(choiceOf(photo), choice)
    assert.equal(inWords(photo), label)
    assert.equal(choiceOf({ ...photo, list: 'check' }), '')
    assert.equal(sortPhoto(lookOf(photo), { siteDone: false, byPerson: true }, { candidates: true, warnings: false, stages: false }).list, 'candidate')
  }
  assert.equal(choiceOf({ list: 'candidate', finished: 'progress', stage: null }), 'progress:unsure')
  assert.equal(choiceOf({ list: 'candidate', finished: 'finished', shows: 'unsure' }), '')
})

test('the site a 플로우 project most likely belongs to', () => {
  const sites = [{ id: '1', name: '가평 솔바람리' }, { id: '2', name: '가평 달빛리' }, { id: '3', name: '춘천 구름골' }]
  assert.equal(suggestSite('가평 솔바람리 (시험)', sites), '1')
  assert.equal(suggestSite('[시공] 춘천시 구름골 주택', sites), '3')
  assert.equal(suggestSite('가평', sites), null, 'two equally good')
  assert.equal(suggestSite('회사 공지', sites), null)
  assert.equal(suggestSite('', sites), null)
})

test('a photo can be approved from 홈페이지 후보, or from 확인 필요 only while that list is switched off', () => {
  const on = { candidates: true, warnings: true, stages: true }, off = { ...on, candidates: false }
  assert.equal(canApprove({ list: 'candidate', reason: '' }, on), true)
  assert.equal(canApprove({ list: 'check', reason: '' }, on), false)
  assert.equal(canApprove({ list: 'check', reason: '' }, off), true)
  assert.equal(canApprove({ list: 'check', reason: 'AI가 확신하지 못함' }, off), false)
  for (const list of ['kept', 'waiting', 'used', 'skipped', 'old', 'same'])
    for (const trust of [on, off]) assert.equal(canApprove({ list, reason: '' }, trust), false, list)
})

test('a face that is blurred no longer keeps a photo out, and one that no box was given for still does', () => {
  const box = { left: 0.1, top: 0.1, right: 0.2, bottom: 0.2 }, seen: Look = { ...bathroom, warnings: ['face', 'plate'] }
  assert.equal(sortPhoto(afterBlurring(seen, [{ what: 'face', ...box }, { what: 'plate', ...box }]), done, trust).list, 'candidate')
  assert.deepEqual(sortPhoto(afterBlurring(seen, [{ what: 'face', ...box }]), done, trust), { list: 'kept', reason: '차량 번호가 보임' })
  assert.deepEqual(seen.warnings, ['face', 'plate'], "the AI's own answer is kept as it was")
})

test('only a photo that could be used is looked at again', () => {
  assert.ok(couldBeUsed({ ...bathroom, warnings: ['face', 'address'] }) && couldBeUsed({ ...bathroom, building: 'unsure' }))
  for (const look of [{ ...bathroom, building: 'no' as const }, { ...bathroom, clear: false }, { ...bathroom, warnings: ['paperwork' as const] }]) assert.equal(couldBeUsed(look), false)
})

test('a tile says what was done to its photo', () => {
  const box = { left: 0, top: 0, right: 1, bottom: 1 }
  assert.equal(editsInWords({ blurs: [{ what: 'face', ...box }, { what: 'face', ...box }, { what: 'address', ...box }], tilt: -2 }), '얼굴, 주소 가림 · 기울기 바로잡음')
  assert.equal(editsInWords({ blurs: null, tilt: null }), '')
  assert.equal(editsInWords({ blurs: [], tilt: 0 }), '')
})
