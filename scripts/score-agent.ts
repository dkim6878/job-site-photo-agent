// The photo agent's accuracy test (the results are in README.md).
// Sends the labelled photos in _agent-test/ to the real AI and counts what it got right. It costs money, so
// it says how much to expect and waits for y. Answers are kept in answers.json and used again while the request and model
// stay the same. --max counts every answer kept so far, not only this run's; one lost on the way back isn't in it.
// Its files, beside the photos: queue.json, [{ id, path }]; labels.json, { id: { state: 'finished' | 'progress' | 'render' | 'unsure' } },
// written by tools/agent_label.mjs; stages.json, [{ path, stage, use: 'tune' | 'score' }], with the stages of src/stages.ts.
// Usage (with ANTHROPIC_API_KEY set, or signed in with `ant auth login`):
//   npx tsx scripts/score-agent.ts tune claude-opus-5-6 --max 15     20 of each label, 6 renders and 33 stage photos; lists each miss
//   npx tsx scripts/score-agent.ts score claude-opus-5-6 --max 15    all the others; totals only, so they can't shape the questions
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline/promises'

import { groups } from '../tools/agent_label.mjs'
import { smallCopy } from '../src/agent/copies'
import { asker, type Look, type Model, PRICES, REQUEST } from '../src/agent/look'
import { score, split, type Truth } from '../src/agent/score'

const [use, model, flag, limit] = process.argv.slice(2) as ['tune' | 'score', Model, string, string]
const max = Number(limit)
if (!['tune', 'score'].includes(use) || !(model in PRICES) || flag !== '--max' || !(max > 0)) {
  console.error('usage: npx tsx scripts/score-agent.ts tune|score claude-opus-5-6|claude-sonnet-5-6|claude-haiku-5-5 --max <dollars>')
  process.exit(2)
}

const root = path.resolve(import.meta.dirname, '..')
const dir = path.join(root, '_agent-test')
const read = (name: string) => JSON.parse(readFileSync(path.join(dir, name), 'utf8'))
const paths = new Map((read('queue.json') as { id: string; path: string }[]).map(x => [x.id, x.path]))
const labelled = groups(existsSync(path.join(dir, 'labels.json')) ? read('labels.json') : {}) as Record<'finished' | 'progress' | 'render', string[]>
// The pass mark needs 80 photos in progress left after tuning. Finished ones have no pass mark, so fewer will do.
const NEEDED = { finished: 60, progress: 100 }
const short = (['finished', 'progress'] as const).filter(k => labelled[k].length < NEEDED[k])
if (short.length) {
  console.error(`not enough labels yet: ${short.map(k => `${k} ${labelled[k].length} of ${NEEDED[k]}`).join(', ')}`)
  process.exit(1)
}

// Some photos are both in 플로우 and on the old website. One used for practice is never scored, nor one scored twice.
const contents = new Map<string, string>()
const content = (file: string) => contents.get(file) ?? contents.set(file, createHash('sha256').update(readFileSync(path.join(root, file))).digest('hex')).get(file)!
const staged = read('stages.json') as { path: string; stage: Truth; use: string }[]
const kinds = [['finished', 20], ['progress', 20], ['render', 6]] as const
const seen = new Set([...kinds.flatMap(([k, n]) => split(labelled[k], n).tune.map(id => paths.get(id)!)), ...staged.filter(s => s.use === 'tune').map(s => s.path)].map(content))
const photos: { truth: Truth; path: string }[] = [
  ...kinds.flatMap(([truth, n]) => split(labelled[truth], n, id => seen.has(content(paths.get(id)!)))[use].map(id => ({ truth, path: paths.get(id)! }))),
  ...staged.filter(s => s.use === use).map(s => ({ truth: s.stage, path: s.path })),
].filter((p, i, all) => use === 'tune' || (!seen.has(content(p.path)) && all.findIndex(q => content(q.path) === content(p.path)) === i))

type Answer = { look: Look | null; cost: number }
const answersFile = path.join(dir, 'answers.json')
const answers: Record<string, Answer> = existsSync(answersFile) ? JSON.parse(readFileSync(answersFile, 'utf8')) : {}
const asked = createHash('sha256').update(REQUEST).digest('hex').slice(0, 12)
const key = (photo: string) => `${model} ${asked} ${photo}`
const spent = () => Object.values(answers).reduce((sum, a) => sum + a.cost, 0)

const todo = photos.filter(p => !(key(p.path) in answers))
const price = PRICES[model]
const each = (3110 * price.in + 400 * price.out) / 1_000_000, most = (5000 * price.in + 4000 * price.out) / 1_000_000
console.log(`${use}, ${model}: ${photos.length} photos, ${todo.length} not asked yet. About $${(todo.length * each).toFixed(2)}. Spent on the test so far: $${spent().toFixed(2)} of $${max}.`)
if (todo.length) {
  const ask = createInterface({ input: process.stdin, output: process.stdout })
  const yes = await ask.question('Send them? (y) ')
  ask.close()
  if (yes.trim() !== 'y') process.exit(0)

  const look = asker(model)
  let running = 0, stopped = false
  const worker = async () => {
    for (let photo = todo.shift(); photo && !stopped; photo = todo.shift()) {
      // Room for the dearest possible answer to every photo on its way, so the limit is never passed.
      if (spent() + (running + 1) * most > max) { stopped = true; console.error(`stopped at the limit of $${max}`); return }
      running++
      try {
        answers[key(photo.path)] = await look(await smallCopy(readFileSync(path.join(root, photo.path))))
        writeFileSync(`${answersFile}.new`, JSON.stringify(answers))
        renameSync(`${answersFile}.new`, answersFile)
      } catch (error) {
        stopped = true   // most likely no credit or no key: the rest would fail the same way
        console.error(`stopped: ${(error as Error).message}`)
      } finally {
        running--
      }
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()])
  console.log(`spent on the test so far: $${spent().toFixed(2)}`)
  if (stopped) process.exit(1)
}

const results = photos.map(p => ({ ...p, look: answers[key(p.path)].look }))
if (use === 'tune') {
  for (const { truth, path: file, look } of results) {
    const missed = truth === 'finished' || truth === 'progress' ? look?.finished !== truth : truth === 'render' ? look?.building !== 'no' : look?.stage !== truth
    if (missed) console.log(`${truth}: ${look ? JSON.stringify(look) : 'declined'}\n  ${file}`)
  }
}
console.log(score(results))
console.log(`cost per photo: $${(photos.reduce((sum, p) => sum + answers[key(p.path)].cost, 0) / photos.length).toFixed(5)}`)
