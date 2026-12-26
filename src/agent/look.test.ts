import assert from 'node:assert/strict'
import { test } from 'node:test'

import Anthropic from '@anthropic-ai/sdk'

import { asker, isPhotoError, type Look } from './look'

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
