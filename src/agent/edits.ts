import sharp, { type Sharp } from 'sharp'

// The changes made to a photo before it can go on the website: faces, number plates and addresses are blurred, and a
// photo taken at a slant is straightened. They are kept as numbers beside the photo and made afresh from the original
// each time (agent/copies.ts), so what staff look at and what goes into 사진 보관함 always have the same ones.

export const HIDDEN = ['face', 'plate', 'address'] as const
/** Something to blur. Its place is in parts of the upright photo's width and height (0 to 1), so it fits any size. */
export type Blur = { what: (typeof HIDDEN)[number]; left: number; top: number; right: number; bottom: number }
/** `tilt`: how many degrees the building leans to the right in the photo. */
export type Edits = { blurs: Blur[]; tilt: number }
export const isEdited = ({ blurs, tilt }: Edits) => blurs.length > 0 || tilt !== 0

const AROUND = 0.2      // blurred beyond each side of the box, as a part of its size: the AI's boxes can be a little tight
const DETAIL = 5        // what is left of a blurred area along its longer side, in dots. A plate has seven or more characters
const LEAST = 0.5, MOST = 6   // degrees. Less can't be seen; more may be meant, and would cut off too much of the photo

const clamp = (value: number, most: number) => Math.min(Math.max(value, 0), most)

/** The photo (already upright and at its final size) with the edits made. Straightening trims its edges. */
export async function withEdits(photo: Sharp, { blurs, tilt }: Edits): Promise<Sharp> {
  let { data, info } = await photo.raw().toBuffer({ resolveWithObject: true })
  const raw = () => ({ width: info.width, height: info.height, channels: info.channels })

  const patches = []
  for (const { left, top, right, bottom } of blurs) {
    const [across, down] = [(right - left) * AROUND, (bottom - top) * AROUND]
    const x = Math.floor(clamp(left - across, 1) * info.width), y = Math.floor(clamp(top - down, 1) * info.height)
    const width = Math.ceil(clamp(right + across, 1) * info.width) - x, height = Math.ceil(clamp(bottom + down, 1) * info.height) - y
    if (width < 1 || height < 1) continue
    // Shrunk to a few dots and stretched again, not only softened: a softened number plate can be worked back out.
    const small = { width: Math.ceil(DETAIL * width / Math.max(width, height)), height: Math.ceil(DETAIL * height / Math.max(width, height)) }
    const dots = await sharp(data, { raw: raw() }).extract({ left: x, top: y, width, height }).resize({ ...small, fit: 'fill' }).raw().toBuffer()
    const input = await sharp(dots, { raw: { ...small, channels: info.channels } }).resize({ width, height, fit: 'fill', kernel: 'cubic' }).raw().toBuffer()
    patches.push({ input, raw: { width, height, channels: info.channels }, left: x, top: y })
  }
  if (patches.length) ({ data, info } = await sharp(data, { raw: raw() }).composite(patches).raw().toBuffer({ resolveWithObject: true }))
  if (!tilt) return sharp(data, { raw: raw() })

  // Turned back, and cut to the largest picture of the same shape with no empty corners.
  const turn = Math.abs(tilt) * Math.PI / 180, { width: w, height: h } = info
  const part = Math.min(w / (w * Math.cos(turn) + h * Math.sin(turn)), h / (w * Math.sin(turn) + h * Math.cos(turn)))
  const width = Math.floor(w * part) - 2, height = Math.floor(h * part) - 2   // less the half-empty pixels along the edge
  ;({ data, info } = await sharp(data, { raw: raw() }).rotate(-tilt).raw().toBuffer({ resolveWithObject: true }))
  return sharp(data, { raw: raw() }).extract({ left: Math.round((info.width - width) / 2), top: Math.round((info.height - height) / 2), width, height })
}

const STEP = 0.25, WIDEST = 15, COLUMNS = 16, BLOCK = 16

/** How many degrees the upright lines in a photo (walls, doors, windows) lean to the right, or 0 when it is straight
 *  enough or the photo doesn't say clearly. Found from the pixels, not by the AI, which would be a degree or two out. */
export async function tiltOf(photo: Buffer): Promise<number> {
  const { data, info: { width, height } } = await sharp(photo).resize({ width: 1280, height: 1280, fit: 'inside', withoutEnlargement: true })
    .greyscale().blur(2).raw().toBuffer({ resolveWithObject: true })

  // How many blocks of 16 x 16 pixels hold one clear line at each lean, in each sixteenth of the photo's width. A block
  // of gravel, leaves or bare wall has no such line and isn't counted.
  const leans = 2 * WIDEST / STEP + 1, lines = Array.from({ length: COLUMNS }, () => new Array<number>(leans).fill(0))
  for (let top = 1; top + BLOCK < height; top += BLOCK) {
    for (let left = 1; left + BLOCK < width; left += BLOCK) {
      let xx = 0, yy = 0, xy = 0
      for (let y = top; y < top + BLOCK; y++) {
        for (let x = left; x < left + BLOCK; x++) {
          const i = y * width + x, across = data[i + 1] - data[i - 1], down = data[i + width] - data[i - width]
          xx += across * across; yy += down * down; xy += across * down
        }
      }
      if (xx + yy < 1600 || Math.hypot(xx - yy, 2 * xy) < 0.95 * (xx + yy)) continue
      const lean = Math.atan2(2 * xy, xx - yy) / 2 * 180 / Math.PI
      if (Math.abs(lean) <= WIDEST) lines[Math.floor((left + BLOCK / 2) / width * COLUMNS)][Math.round((lean + WIDEST) / STEP)]++
    }
  }

  // A camera pointed up or down makes upright lines lean towards each other: by `spread` more at the right edge than at
  // the left. Only the lean in the middle of the photo is the camera's own slant, so both are looked for together.
  const along = (column: number, { tilt, spread }: { tilt: number; spread: number }) => {
    const i = Math.round((tilt + spread * ((column + 0.5) / COLUMNS - 0.5) + WIDEST) / STEP), list = lines[column]
    return (list[i - 1] ?? 0) + (list[i] ?? 0) + (list[i + 1] ?? 0)
  }
  let best = { tilt: 0, spread: 0 }, most = 0
  for (let tilt = -10; tilt <= 10; tilt += STEP) {
    for (let spread = -20; spread <= 20; spread++) {
      const score = lines.reduce((sum, _, c) => sum + Math.sqrt(along(c, { tilt, spread })), 0) * (1 - Math.abs(spread) / 100)   // the root: lines in many places count for more than one long one
      if (score > most) { best = { tilt, spread }; most = score }
    }
  }

  // Believed only if enough of the lines agree on both sides of the photo: one leaning pole isn't a slant.
  const agree = (from: number) => {
    const half = lines.slice(from, from + COLUMNS / 2), hits = half.map((_, i) => along(from + i, best))
    return hits.filter(n => n > 2).length > 1 && hits.reduce((a, b) => a + b, 0) > 0.15 * half.flat().reduce((a, b) => a + b, 0)
  }
  const size = Math.abs(best.tilt)
  return agree(0) && agree(COLUMNS / 2) && size >= LEAST && size <= MOST ? best.tilt : 0
}
