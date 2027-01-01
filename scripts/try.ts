// Asks the AI about your own photos, says which list each would go to, and saves the blurred and straightened picture
// beside it (photo.jpg.edited.webp). The photos are sent to Anthropic, and each one costs about two cents on your own account.
// Usage (with ANTHROPIC_API_KEY set, or signed in with `ant auth login`): npm run try -- photo.jpg another.heic
import { readFile, writeFile } from 'node:fs/promises'

import { smallCopy } from '../src/agent/copies'
import { isEdited, tiltOf } from '../src/agent/edits'
import { asker, CLOSER, finder } from '../src/agent/look'
import { afterBlurring, couldBeUsed, sortPhoto } from '../src/agent/rules'
import { AGENT } from '../src/agent/settings'

const LISTS = { check: 'needs a person to check', candidate: 'could go on the website', kept: 'kept out' }
const files = process.argv.slice(2)
if (!files.length) {
  console.error('usage: npm run try -- photo.jpg another.heic')
  process.exit(2)
}

const ask = asker(AGENT.model), find = finder(AGENT.model)
for (const file of files) {
  const original = await readFile(file), copy = await smallCopy(original), { look, cost } = await ask(copy)
  // As in src/agent/round.ts.
  const wanted = Boolean(look && couldBeUsed(look)), found = wanted ? await find(await smallCopy(original, CLOSER)) : { blurs: [], cost: 0 }
  const edits = { blurs: found.blurs ?? [], tilt: wanted ? await tiltOf(copy) : 0 }, seen = look && found.blurs && afterBlurring(look, found.blurs)
  console.log(`${file}  ($${(cost + found.cost).toFixed(4)})\n  ${JSON.stringify(look)}`)
  console.log(`  to blur: ${found.blurs ? edits.blurs.map(b => b.what).join(', ') || 'nothing' : 'no answer'}; leaning: ${edits.tilt} degrees`)
  if (isEdited(edits)) {
    await writeFile(`${file}.edited.webp`, await smallCopy(original, 3840, edits, 95))
    console.log(`  saved as ${file}.edited.webp`)
  }
  // Where it goes also depends on whether its house is done.
  for (const siteDone of [true, false]) {
    const { list, reason } = sortPhoto(seen, { siteDone, byPerson: false }, AGENT)
    console.log(`  ${siteDone ? 'house done:       ' : 'still being built:'} ${LISTS[list]}${reason && ` (${reason})`}`)
  }
}
