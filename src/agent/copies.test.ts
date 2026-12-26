import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import sharp from 'sharp'

import { deleteCopy, isHeic, readCopy, saveCopy, smallCopy } from './copies'

const plain = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: '#4a7' } }).jpeg()

test('a large photo becomes 1280 px WebP without its hidden location', async () => {
  const original = await plain(4000, 3000).withExif({ IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '37/1 30/1 0/1' } }).toBuffer()
  assert.ok((await sharp(original).metadata()).exif, 'the test photo itself carries a location')
  const copy = await sharp(await smallCopy(original)).metadata()
  assert.deepEqual([copy.format, copy.width, copy.height, copy.exif], ['webp', 1280, 960, undefined])
})

test('a photo taken sideways comes out upright', async () => {
  const copy = await sharp(await smallCopy(await plain(4000, 3000).withMetadata({ orientation: 6 }).toBuffer())).metadata()
  assert.deepEqual([copy.width, copy.height], [960, 1280])
})

test('a small photo is not enlarged', async () => {
  assert.equal((await sharp(await smallCopy(await plain(800, 600).toBuffer())).metadata()).width, 800)
})

test("an iPhone's HEIC photo is read", async () => {
  const heic = readFileSync(path.join(import.meta.dirname, '../../tools/tiny.heic'))
  assert.ok(isHeic(heic) && !isHeic(await plain(10, 10).toBuffer()))
  const copy = await sharp(await smallCopy(heic)).metadata()
  assert.deepEqual([copy.format, copy.width, copy.height], ['webp', 64, 48])
})

test('an AVIF photo is not taken for an HEIC one, whichever of its names comes first', async () => {
  const avif = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#4a7' } }).avif().toBuffer()
  const other = Buffer.from(avif)
  other.write('mif1', 8, 'latin1')
  for (const file of [avif, other]) assert.equal(isHeic(file), false)
  assert.equal((await sharp(await smallCopy(avif)).metadata()).width, 64)
})

test('a file that is not a readable photo throws, and the next one still works', async () => {
  await assert.rejects(smallCopy(Buffer.from('not a photo')))
  await assert.rejects(smallCopy(Buffer.alloc(0)))
  await assert.rejects(smallCopy(Buffer.from('\0\0\0\x18ftypheic then nothing useful', 'latin1')))
  assert.ok(await smallCopy(await plain(100, 100).toBuffer()))
})

test('a photo over 50 million pixels is refused', async () => {
  await assert.rejects(smallCopy(await plain(8000, 6300).toBuffer()))
})

test('a copy is kept, read back and deleted by its number, and nothing else can be asked for', async () => {
  process.env.INCOMING_DIR = mkdtempSync(path.join(tmpdir(), 'incoming-'))
  const id = '0b0f3c1e-1111-4222-8333-444455556666', copy = Buffer.from('copy')
  assert.equal(await readCopy(id), null)
  await saveCopy(id, copy)
  assert.deepEqual(await readCopy(id), copy)
  await deleteCopy(id)
  await deleteCopy(id)
  assert.equal(await readCopy(id), null)
  for (const bad of ['../../.env', '', id + '/..']) {
    await assert.rejects(readCopy(bad))
    await assert.rejects(saveCopy(bad, copy))
  }
})
