// Asks the AI about your own photos and says which list each would go to. The photos are sent to Anthropic, and each one
// costs about a cent on your own account.
// Usage (with ANTHROPIC_API_KEY set, or signed in with `ant auth login`): npm run try -- photo.jpg another.heic
import { readFile } from 'node:fs/promises'

import { smallCopy } from '../src/agent/copies'
import { asker } from '../src/agent/look'
import { sortPhoto } from '../src/agent/rules'
import { AGENT } from '../src/agent/settings'

const LISTS = { check: 'needs a person to check', candidate: 'could go on the website', kept: 'kept out' }
const files = process.argv.slice(2)
if (!files.length) {
  console.error('usage: npm run try -- photo.jpg another.heic')
  process.exit(2)
}

const ask = asker(AGENT.model)
for (const file of files) {
  const { look, cost } = await ask(await smallCopy(await readFile(file)))
  console.log(`${file}  ($${cost.toFixed(4)})\n  ${JSON.stringify(look)}`)
  // Where it goes also depends on whether its house is done.
  for (const siteDone of [true, false]) {
    const { list, reason } = sortPhoto(look, { siteDone, byPerson: false }, AGENT)
    console.log(`  ${siteDone ? 'house done:       ' : 'still being built:'} ${LISTS[list]}${reason && ` (${reason})`}`)
  }
}
