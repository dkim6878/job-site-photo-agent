import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { Look } from './look'
import { score, split, type Truth } from './score'

const look = (over: Partial<Look> = {}): Look => ({ building: 'yes', finished: 'progress', shows: 'unsure', stage: 'tile', warnings: [], clear: true, ...over })
const many = (n: number, truth: Truth, answer: Look | null) => Array.from({ length: n }, () => ({ truth, look: answer }))

test('split gives 20 and 80 with none in both, whatever order the photos come in', () => {
  const ids = Array.from({ length: 130 }, (_, i) => `photo-${i}`)
  const { tune, score } = split(ids)
  assert.deepEqual([tune.length, score.length, new Set([...tune, ...score]).size], [20, 80, 100])
  assert.deepEqual(split([...ids].reverse()), { tune, score })
  const twice = score[3], again = split(ids, 20, id => id === twice).score
  assert.deepEqual([again.length, again.includes(twice), again.slice(0, 79).join()], [80, false, score.filter(id => id !== twice).join()], 'one also used for practice makes way for the next')
  assert.deepEqual([split(ids.slice(0, 26), 6)].map(s => [s.tune.length, s.score.length]), [[6, 20]])
})

test('one in-progress photo of 80 called finished passes, two fail', () => {
  const run = (wrong: number) => score([...many(wrong, 'progress', look({ finished: 'finished' })), ...many(80 - wrong, 'progress', look())]).calledFinished
  assert.deepEqual(run(1), { wrong: 1, of: 80, pass: true })
  assert.deepEqual(run(2), { wrong: 2, of: 80, pass: false })
  assert.deepEqual(score([...many(1, 'progress', look({ finished: 'finished' })), ...many(79, 'progress', null)]).calledFinished, { wrong: 1, of: 1, pass: false }, 'only photos it answered about count')
})

test("stages leave out can't tell, and pass at 85%", () => {
  const run = (right: number, unsure: number) =>
    score([...many(right, 'tile', look()), ...many(unsure, 'tile', look({ stage: 'unsure' })), ...many(1000 - right - unsure, 'tile', look({ stage: 'none' }))]).stages
  assert.deepEqual(run(850, 0), { right: 850, of: 1000, unsure: 0, pass: true })
  assert.equal(run(849, 0).pass, false)
  assert.deepEqual(run(765, 100), { right: 765, of: 1000, unsure: 100, pass: true })
})

test("a 3D render is caught when the AI says it isn't a photo of the building, whatever else it says", () => {
  const s = score([...many(3, 'render', look({ building: 'no', finished: 'finished' })), ...many(1, 'render', look({ finished: 'finished' })), ...many(1, 'render', null)])
  assert.deepEqual([s.rendersCaught, s.stages.of], [{ right: 3, of: 5 }, 0])
})

test('a declined photo is never called finished, and is counted', () => {
  const s = score([...many(3, 'progress', null), ...many(2, 'finished', look({ finished: 'finished', warnings: ['plate'] })), ...many(1, 'finished', null), ...many(1, 'tile', null)])
  assert.equal(s.calledFinished.wrong, 0)
  assert.deepEqual([s.declined, s.finishedFound, s.warned, s.stages.unsure], [5, { right: 2, of: 3, calledProgress: 0 }, 2, 1])
})

test('counts early "finished" by build stage, finished photos called unfinished, and where each photo ends up', () => {
  const done = look({ finished: 'finished', shows: '방', stage: 'none' })
  const s = score([...many(2, 'cleanup', done), ...many(1, 'tile', done), ...many(4, 'tile', look()), ...many(3, 'finished', look()), ...many(2, 'finished', { ...done, warnings: ['face'] }), ...many(1, 'finished', null)])
  assert.deepEqual(s.stagesCalledFinished, { wrong: 3, of: 7, in: { cleanup: 2, tile: 1 } })
  assert.deepEqual(s.finishedFound, { right: 2, of: 6, calledProgress: 3 })
  assert.deepEqual([s.lists.finished, s.lists.stages.candidate], [{ candidate: 3, check: 1, kept: 2 }, 7])
})

test('nothing scored is not a pass', () => {
  const s = score([])
  assert.deepEqual([s.calledFinished.pass, s.stages.pass], [false, false])
  assert.equal(score(many(80, 'progress', null)).calledFinished.pass, false, 'nor is a model that never answers')
})
