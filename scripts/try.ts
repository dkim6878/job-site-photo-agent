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
  // As for a site whose house is done. On one still being built, a photo that looks finished waits for a person.
  const { list, reason } = sortPhoto(look, { siteDone: true, byPerson: false }, AGENT)
  console.log(`${file}: ${LISTS[list]}${reason && ` (${reason})`}\n  ${JSON.stringify(look)}, $${cost.toFixed(4)}`)
}
