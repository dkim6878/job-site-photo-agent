import assert from 'node:assert/strict'
import { test } from 'node:test'

import Anthropic from '@anthropic-ai/sdk'
import sharp from 'sharp'

import { asker, CLOSER, finder, isPhotoError, type Look } from './look'

const bathroom: Look = { building: 'yes', finished: 'finished', shows: '욕실', stage: 'none', warnings: [], clear: true }

/** Stands in for the API: answers with `reply` (or throws it) and keeps what it was sent. */
function fake(reply: unknown) {
  const sent: any[] = []
  const create = async (body: unknown) => { sent.push(body); if (reply instanceof Error) throw reply; return reply }
  return { sent, client: { messages: { create } } as unknown as Anthropic }
}
const answer = (over: object = {}) => ({
  stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify(bathroom) }],
  usage: { input_tokens: 3110, output_tokens: 400 }, ...over,
})

test('sends the photo and the fixed questions, and nothing else', async () => {
  const { client, sent } = fake(answer())
  await asker('claude-opus-5-6', client)(Buffer.from('photo'))
  const [body] = sent
  assert.deepEqual([body.model, body.output_config.effort, body.system, body.messages.length], ['claude-opus-5-6', 'low', undefined, 1])
  const [image, text, ...rest] = body.messages[0].content
  assert.deepEqual(image, { type: 'image', source: { type: 'base64', media_type: 'image/webp', data: Buffer.from('photo').toString('base64') } })
  assert.equal(text.type, 'text')
  assert.equal(rest.length, 0)
  await asker('claude-opus-5-6', client)(Buffer.from('another'))
  assert.equal(sent[1].messages[0].content[1].text, text.text, 'the questions are the same for every photo')
})

test('gives back the answer and what it cost', async () => {
  const { look, cost } = await asker('claude-opus-5-6', fake(answer()).client)(Buffer.from('x'))
  assert.deepEqual(look, bathroom)
  assert.equal(cost.toFixed(5), '0.02044')
  assert.equal((await asker('claude-haiku-5-5', fake(answer()).client)(Buffer.from('x'))).cost.toFixed(6), '0.000511')
})

test('an answer that was declined, cut off or broken is no answer, but still costs', async () => {
  for (const stop_reason of ['refusal', 'max_tokens', 'schema_enforcement_failed']) {
    const { look, cost } = await asker('claude-opus-5-6', fake(answer({ stop_reason })).client)(Buffer.from('x'))
    assert.equal(look, null)
    assert.ok(cost > 0)
  }
  for (const text of ['{"buil', 'null', '{}', JSON.stringify({ ...bathroom, finished: 'nearly' }), JSON.stringify({ ...bathroom, warnings: 'face' }), JSON.stringify({ ...bathroom, warnings: ['dog'] }), JSON.stringify({ ...bathroom, clear: 'yes' })]) {
    const { look, cost } = await asker('claude-opus-5-6', fake(answer({ content: [{ type: 'text', text }] })).client)(Buffer.from('x'))
    assert.equal(look, null, text)
    assert.ok(cost > 0)
  }
})

test('nothing but the six answers is passed on', async () => {
  const text = JSON.stringify({ ...bathroom, checkedBy: 'someone', hash: 'x' })
  assert.deepEqual((await asker('claude-opus-5-6', fake(answer({ content: [{ type: 'text', text }] })).client)(Buffer.from('x'))).look, bathroom)
})

test('an API error is thrown, and only one about the photo itself counts against the photo', async () => {
  const error = (status: number, message: string) =>
    Anthropic.APIError.generate(status, { type: 'error', error: { type: 'x', message } }, message, new Headers())
  for (const [status, message, aboutPhoto] of [
    [401, 'invalid x-api-key', false], [429, 'rate limit', false], [500, 'internal', false],
    [400, 'Your credit balance is too low to access the Anthropic API.', false],
    [400, 'messages.0.content.0.image.source.base64: Could not process image', true],
    [400, 'This model does not support image input.', false],
  ] as const) {
    await assert.rejects(asker('claude-opus-5-6', fake(error(status, message)).client)(Buffer.from('x')), e => isPhotoError(e) === aboutPhoto, message)
  }
  assert.equal(isPhotoError(new Error('image')), false)
})

const photo = await sharp({ create: { width: 1000, height: 500, channels: 3, background: '#888' } }).webp().toBuffer()
const places = (boxes: unknown, over: object = {}) => answer({ content: [{ type: 'text', text: JSON.stringify({ boxes }) }], ...over })

test('what has to be blurred comes back in parts of the photo, never outside it', async () => {
  const { client, sent } = fake(places([{ what: 'face', left: 100, top: 50, right: 200, bottom: 150 }, { what: 'plate', left: 900, top: 400, right: 1004, bottom: 500 }]))
  const { blurs, cost } = await finder('claude-sonnet-5-6', client)(photo)
  assert.deepEqual(blurs, [{ what: 'face', left: 0.1, top: 0.1, right: 0.2, bottom: 0.3 }, { what: 'plate', left: 0.9, top: 0.8, right: 1, bottom: 1 }])
  assert.ok(cost > 0)
  assert.match(sent[0].messages[0].content[1].text, /1000 pixels wide and 500 pixels high/)
  assert.deepEqual((await finder('claude-sonnet-5-6', fake(places([])).client)(photo)).blurs, [])
})

test('a broken box, or no answer, is not taken for nothing to blur', async () => {
  const box = { what: 'face', left: 100, top: 50, right: 200, bottom: 150 }
  for (const boxes of [null, [null], [{ ...box, right: 100 }], [{ ...box, top: 'x' }], [{ ...box, what: 'paperwork' }], [box, { ...box, left: undefined }], [{ ...box, left: 1200, right: 1300 }]])
    assert.equal((await finder('claude-sonnet-5-6', fake(places(boxes)).client)(photo)).blurs, null, JSON.stringify(boxes))
  for (const stop_reason of ['refusal', 'max_tokens']) assert.equal((await finder('claude-sonnet-5-6', fake(places([box], { stop_reason })).client)(photo)).blurs, null)
})

test('the AI sees the copy it is asked about at its own size', () => {
  // The limits for Claude 4.7 and later: platform.claude.com/docs/en/build-with-claude/vision-coordinates
  assert.ok(CLOSER <= 2576 && Math.ceil(CLOSER / 28) ** 2 <= 4784)
})
