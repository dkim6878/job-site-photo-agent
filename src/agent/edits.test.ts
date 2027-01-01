import assert from 'node:assert/strict'
import { test } from 'node:test'

import sharp from 'sharp'

import { smallCopy } from './copies'
import { type Blur, tiltOf } from './edits'

/** A made-up front of a house, leaning `lean` degrees to the right: windows and doors on a wall. */
const house = (lean: number) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900">
  <rect width="1200" height="900" fill="#cdb"/><g transform="rotate(${lean} 600 450)">
  ${[60, 300, 540, 780, 1020].map(x => `<rect x="${x}" y="120" width="120" height="640" fill="#345"/>`).join('')}</g></svg>`)).png().toBuffer()
const pixels = async (image: Buffer) => sharp(image).removeAlpha().raw().toBuffer({ resolveWithObject: true })
/** How much the brightness varies in a part of a picture. */
const detail = async (image: Buffer, left: number, top: number, width: number, height: number) =>
  (await sharp(await sharp(image).extract({ left, top, width, height }).png().toBuffer()).stats()).channels[0].stdev

// Stripes three pixels wide, like the writing on a plate.
const stripes = sharp({ create: { width: 9, height: 2, channels: 3, background: '#fff' } })
  .composite([{ input: { create: { width: 3, height: 2, channels: 3, background: '#000' } }, left: 0, top: 0 }]).png().toBuffer()
const written = async () => sharp({ create: { width: 900, height: 600, channels: 3, background: '#fff' } }).composite([{ input: await stripes, tile: true }]).png().toBuffer()

test('what is in a box can no longer be read, and the rest of the photo is as it was', async () => {
  const photo = await written(), plate: Blur = { what: 'plate', left: 0.4, top: 0.4, right: 0.6, bottom: 0.5 }
  const plain = await smallCopy(photo), edited = await smallCopy(photo, 1280, { blurs: [plate], tilt: 0 })
  assert.ok(await detail(plain, 360, 240, 180, 60) > 80)
  assert.ok(await detail(edited, 360, 240, 180, 60) < 12, String(await detail(edited, 360, 240, 180, 60)))
  assert.ok(await detail(edited, 0, 0, 300, 600) > 80)
})

test('a box at the edge, of one pixel, or over the whole photo is blurred too', async () => {
  const photo = await written()
  for (const [left, top, right, bottom] of [[0.9, 0.9, 1, 1], [0, 0, 0.001, 0.001], [0, 0, 1, 1], [0.999, 0, 1, 1]])
    assert.equal((await sharp(await smallCopy(photo, 1280, { blurs: [{ what: 'face', left, top, right, bottom }], tilt: 0 })).metadata()).width, 900)
  assert.ok(await detail(await smallCopy(photo, 1280, { blurs: [{ what: 'face', left: 0.9, top: 0.9, right: 1, bottom: 1 }], tilt: 0 }), 820, 545, 80, 55) < 12)
})

test('a black-and-white photo, and one with see-through parts, can be edited', async () => {
  const edits = { blurs: [{ what: 'face' as const, left: 0.2, top: 0.2, right: 0.5, bottom: 0.5 }], tilt: 2 }
  for (const photo of [await sharp(await written()).greyscale().png().toBuffer(), await sharp(await written()).ensureAlpha(0.5).png().toBuffer()])
    assert.ok(await smallCopy(photo, 1280, edits))
})

test('a slant is measured, and a straight photo is left alone', async () => {
  for (const lean of [-4, -1.5, 1, 3]) assert.ok(Math.abs(await tiltOf(await house(lean)) - lean) <= 0.5, `${lean}: ${await tiltOf(await house(lean))}`)
  assert.equal(await tiltOf(await house(0)), 0)
  assert.equal(await tiltOf(await house(11)), 0, 'too far to be a slip of the hand')
  assert.equal(await tiltOf(await sharp({ create: { width: 800, height: 600, channels: 3, background: '#888' } }).png().toBuffer()), 0, 'nothing to go by')
  const pole = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900"><rect width="1200" height="900" fill="#cdb"/><rect x="200" y="50" width="40" height="800" fill="#345" transform="rotate(4 220 450)"/></svg>')
  assert.equal(await tiltOf(await sharp(pole).png().toBuffer()), 0, 'one leaning pole')
})

test('straightened: upright, the same shape, and no empty corners', async () => {
  for (const lean of [-4, 3]) {
    const straight = await smallCopy(await house(lean), 1280, { blurs: [], tilt: lean })
    assert.equal(await tiltOf(straight), 0)
    const { data, info } = await pixels(straight)
    assert.ok(Math.abs(info.width / info.height - 4 / 3) < 0.01 && info.width > 1000, `${info.width} x ${info.height}`)
    for (const [x, y] of [[0, 0], [info.width - 1, 0], [0, info.height - 1], [info.width - 1, info.height - 1]])
      assert.ok(data[(y * info.width + x) * info.channels] > 150, `corner ${x}, ${y}`)
  }
})

test('blurred where the thing is, also when the photo is straightened afterwards', async () => {
  const edited = await smallCopy(await written(), 1280, { blurs: [{ what: 'plate', left: 0.4, top: 0.4, right: 0.6, bottom: 0.6 }], tilt: 5 })
  const { width, height } = await sharp(edited).metadata()
  assert.ok(await detail(edited, Math.round(width / 2) - 50, Math.round(height / 2) - 30, 100, 60) < 12)
})
