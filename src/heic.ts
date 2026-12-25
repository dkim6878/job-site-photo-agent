import decodeHeic from 'heic-decode'
import sharp from 'sharp'

import { oneAtATime } from './queue'

// Turning iPhone photos (HEIC/HEIF) into JPEG, for uploads (collections/Media.ts) and the photo agent (agent/copies.ts).
// The photo processor (sharp) cannot read HEIC: heic-decode (libheif) reads the pixels and sharp writes the JPEG.

/** An iPhone's 48 MP mode is just under. A bigger photo is refused before decoding: its pixels alone would take a few hundred MB. */
export const MAX_PIXELS = 50_000_000
export class TooBig extends Error {}

// The photo processor works on one photo with one thread at a time and keeps no cache between photos: the server is
// small and also runs the database, so a few large photos at once must not take all of its memory.
sharp.concurrency(1)
sharp.cache(false)

export async function heicToJpeg(data: Buffer): Promise<Buffer> {
  let images: Awaited<ReturnType<typeof decodeHeic.all>> | undefined
  try {
    images = await decodeHeic.all({ buffer: data })
    const [first] = images
    if (first.width * first.height > MAX_PIXELS) throw new TooBig()
    const { width, height, data: pixels } = await first.decode()
    return await sharp(Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength), { raw: { width, height, channels: 4 } })
      .jpeg({ quality: 92 }).toBuffer()
  } finally {
    images?.dispose()
  }
}

/** One conversion at a time: each holds a few hundred MB while it runs, and the server is small. */
export const oneConversion = <T>(work: () => Promise<T>): Promise<T> => oneAtATime('conversion', work)
