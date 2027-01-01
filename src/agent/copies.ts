import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

import sharp from 'sharp'

import { heicToJpeg, MAX_PIXELS, oneConversion } from '../heic'
import { type Edits, isEdited, withEdits } from './edits'

// The photo agent's own small copy of each 플로우 photo: what the AI is shown and, with its edits (agent/edits.ts) made,
// what staff see until they approve one.

// By content, not by name: HEIC and AVIF files both start with an `ftyp` box naming what they can be read as, and sharp
// reads AVIF itself.
export const isHeic = (data: Buffer) => data.toString('latin1', 4, 8) === 'ftyp' && !/avi[fs]/.test(data.toString('latin1', 8, Math.min(data.readUInt32BE(0), 64)))

/** Upright, at most `size` px on the long side, WebP, with the camera's hidden information (such as the location) left
 *  out, and with `edits` made if there are any. */
export const smallCopy = (original: Buffer, size = 1280, edits?: Edits, quality = 80): Promise<Buffer> =>
  oneConversion(async () => {
    const photo = sharp(isHeic(original) ? await heicToJpeg(original) : original, { limitInputPixels: MAX_PIXELS })
      .autoOrient()
      .resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true })
    return (edits && isEdited(edits) ? await withEdits(photo, edits) : photo).webp({ quality }).toBuffer()
  })

// The copies are kept on this computer's own disk, never in S3 or admin/media/, where anyone with a photo's address can
// open it. On the server INCOMING_DIR is outside the release folders, so a deploy leaves them alone. Named by the
// photo's number in 들어온 사진.
function fileOf(id: string): string {
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) throw new Error('not a photo number')
  return path.join(path.resolve(process.env.INCOMING_DIR || 'incoming'), `${id}.webp`)
}

export async function saveCopy(id: string, copy: Buffer): Promise<void> {
  const file = fileOf(id)
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  await writeFile(file, copy, { mode: 0o600 })
}

export async function readCopy(id: string): Promise<Buffer | null> {
  return readFile(fileOf(id)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
}

export const deleteCopy = async (id: string): Promise<void> => rm(fileOf(id), { force: true })
