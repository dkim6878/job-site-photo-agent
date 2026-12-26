# Job-site photo agent

Sorts the photos a homebuilder's crew takes at building sites, and puts the ones worth showing into website drafts. A person approves every photo first, and nothing is published by the program.

It's built for Nature Housing, a homebuilding company in Korea.

**Where it stands (December 2026):** it sorts real job-site photos and puts them in website drafts in testing. It isn't connected to the company's work app yet, and staff aren't using it yet.

## The problem

The crew already posts photos in Flow (플로우), the work app the company uses. Getting one onto the website means finding it, working out what it shows, downloading it, uploading it and tagging it.

The crew shouldn't have to learn anything new. They keep posting where they always have, and the agent reads from there.

## How it works

```mermaid
flowchart TD
    A[Crew posts photos in Flow] --> B[Every 10 minutes: find new photos,<br>keep a small private copy]
    B --> C[Claude answers six fixed questions<br>about each photo]
    C --> D{Plain code sorts it,<br>in this order}
    D -->|1. a 3D render or no building in it,<br>or a face, number plate, address or paperwork| E[Kept out]
    D -->|2. the AI isn't sure, or it looks finished<br>on a site still being built| F[A person checks]
    D -->|3. too blurry or dark| E
    D -->|4. everything else, tagged finished<br>or in progress| G[Could go on the website]
    F -->|corrected| D
    G --> H[A person opens it and approves]
    H --> I[Website draft]
    I --> J[A person publishes]
```

![The staff screen: photos sorted into lists, each with a menu for what it shows, and four finished ones ticked and ready to go into a website draft](docs/staff-screen.png)

*The staff screen, in Korean. Drawings stand in for the photos, because the real ones show customers' homes.*

- **The AI only answers questions.** Is this a real photo of the building? Is what it shows finished? Which room? Which build stage (asked, but not used for now)? Is anything private in view? Is it clear enough? It picks from fixed answers and can't do anything else.
- **Code decides what happens next,** in a fixed order, so the same answers always lead to the same place ([`rules.ts`](src/agent/rules.ts)).
- **It only reads from Flow.** It never posts, changes or deletes anything there.
- **It picks up where it stopped.** Each photo is written down before anything is done with it, so an outage or a restart doesn't lose any ([`round.ts`](src/agent/round.ts)). If nothing has worked for a day, it e-mails the company.
- **Staff correct it from the list.** Under each photo is a menu for what it shows, and picking an answer saves it. A click on the photo opens it full size ([`IncomingGrid.tsx`](src/components/IncomingGrid.tsx)).
- **What a person looked at is what goes in.** Before a photo goes into a draft, the program downloads the original again and checks that it's the same file, and that nobody changed the entry in the meantime ([`approve.ts`](src/agent/approve.ts)).

## How accurate it is

I labelled 220 photos from Flow by hand: 122 in progress, 69 finished, 26 3D renders, and 3 I couldn't tell. Another 233 came from the company's old website, which had already filed them by build stage. 79 of them were for practice. The scores below come from 346 others, and the pass marks were set before the test. (The last 28 were spares, duplicates and the 3 I couldn't tell.)

| | Opus 5.6 | Sonnet 5.6 | Haiku 5.5 |
|---|---|---|---|
| Unfinished work called finished (pass: at most 1 of 80) | 0 of 80 | 0 of 80 | 0 of 80 |
| The same, on photos from the old website | 11 of 197 | 12 of 197 | 11 of 197 |
| Finished work recognized | 25 of 49 | 24 of 49 | 22 of 49 |
| Finished work called unfinished | 19 of 49 | 19 of 49 | 26 of 49 |
| 3D renders kept out | 20 of 20 | 20 of 20 | 20 of 20 |
| Build stage right (pass: 85%) | 127 of 197 (**fail**) | 118 of 197 (**fail**) | 117 of 197 (**fail**) |
| Cost per 1,000 photos | $14.60 | $8.70 | $0.36 |

Each photo went in as a 1,280-pixel copy, with no text about it and the effort setting on low. Where the numbers don't add up to 49, the model said it couldn't tell. Leaving out "can't tell", the build stages come to 70%, 66% and 59%, which still fails.

What that led to:

- **It runs on Sonnet.** It scored about the same as Opus on the parts that are switched on, for 60% of the price. Haiku is far cheaper, but it called more finished rooms unfinished, where the others more often said they couldn't tell.
- **Build stages are switched off.** The AI's answer isn't used, and staff pick the stage from the menu.
- **It leans towards "unfinished".** It finds only about half of the finished photos by itself. Most of the ones it misses still reach the website list, but tagged as work in progress, so a person has to notice and correct them. A rewritten question did worse on the practice photos (14 of 20 finished ones found, against 16), so the old wording stayed.
- **A photo that looks finished on a site still being built always waits for a person,** whatever the AI says.

Reasons not to read too much into this:

- The 0 of 80 flatters it. The 12 that Sonnet got wrong on the old website's photos were all late-stage rooms (tiling, lighting, clean-up), and some of those do look finished. Even taken alone, 0 of 80 only says the true rate is probably under 4%.
- The answer key is my own labels and the old website's stages. Nobody else has checked either.
- 31 of the 149 Flow photos I scored came from the same folder as a practice photo, so they may show the same room.
- The three models are close enough that another set of photos could reorder them.

In a run of the whole process with 12 real photos, set up as a finished site, all 12 were sorted within about a minute. Of five finished ones, it got three right, called one unfinished and left one for a person. It called all five unfinished ones unfinished, though it held two of them back because it flagged workers' faces, and it kept out both 3D renders.

## Does it save time?

I had a script do the same job both ways, on real photos in a practice copy of the admin: pick 6 photos out of 20, tag them and put them in a site's draft. It counted the clicks a person would need.

| | By hand | First version | Now |
|---|---|---|---|
| Clicks | 35 | 39 to 40 | 26 |

The first version took more clicks than doing it by hand, because each photo had to be opened, tagged and saved on its own page. That's why the menu under each photo exists.

In time, I project about 80 seconds with the agent, against 98 to 148 by hand: 19 to 46% less. The low end is someone who skims small previews, and the high end is someone who opens all 20.

That's an estimate, and **no person has timed the whole job yet**. It adds up [standard times](https://en.wikipedia.org/wiki/Keystroke-level_model) for clicking and deciding (typically off by about 21%), the waits the script measured, and my own pace when I labelled photos, 3.3 seconds each. It leaves out finding and downloading the photos in Flow, which the agent is meant to take over.

## What isn't tested

- **The real Flow.** The company's key hasn't been issued yet. It's been tested against a [stand-in](tools/flow_standin.mjs) made from Flow's documentation, and what the documentation leaves open is listed at the top of that file.
- **Faces, number plates, addresses and paperwork.** The AI warns about them, but nobody has labelled which photos really have them, so I can't say how many it misses. The screen says so, and staff have to confirm they've looked, at full size if they need to, before a photo goes into a draft.
- **Which room it is, and whether a photo is clear enough.** Nobody has labelled those either. Staff see both and can correct them.

## Where the photos go

Small copies, with the location data taken out, go to Anthropic to be looked at. They're also kept on the company's server for a year, for logged-in staff only. An approved photo goes into the website's photo storage at once. It isn't on any page until someone publishes the draft, but anyone with its exact address could open it, and the confirmation says so.

## What's here

The company's website and its staff admin are private, so this is only the agent.

| Runs on its own | |
|---|---|
| [`src/agent/look.ts`](src/agent/look.ts) | The questions, and the call to Claude |
| [`src/agent/rules.ts`](src/agent/rules.ts) | What happens after the AI answers |
| [`src/agent/flow.ts`](src/agent/flow.ts) | Reading photos out of Flow |
| [`src/agent/copies.ts`](src/agent/copies.ts) | The small private copies, with the location data taken out |
| [`scripts/score-agent.ts`](scripts/score-agent.ts), [`tools/agent_label.mjs`](tools/agent_label.mjs) | The accuracy test, and the page I labelled photos on |
| [`tools/flow_standin.mjs`](tools/flow_standin.mjs), [`scripts/check-flow.ts`](scripts/check-flow.ts) | A stand-in for Flow, and the first check to run on the real one |

| Needs the company's admin (to read, not run) | |
|---|---|
| [`src/agent/round.ts`](src/agent/round.ts), [`timer.ts`](src/agent/timer.ts), [`mail.ts`](src/agent/mail.ts) | One round of work, when it runs, and its e-mails |
| [`src/agent/approve.ts`](src/agent/approve.ts) | Putting approved photos in a draft |
| [`src/collections`](src/collections), [`src/components`](src/components) | What's stored, and the staff screens (in Korean) |
| [`in-the-admin/check-agent.ts`](in-the-admin/check-agent.ts) | 112 checks of the whole process, with the stand-in Flow and a made-up AI |

The test photos aren't here because they show customers' homes.

## Run it

Needs Node.js 22.13 or newer.

```bash
npm install
npm test       # 57 tests, no key needed
```

To try it on your own photos, sign in with `ant auth login` or set `ANTHROPIC_API_KEY` ([how to install `ant`](https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart)). The photos are sent to Anthropic, and each costs about a cent.

```bash
npm run try -- photo.jpg
```

To see it read from the stand-in Flow, run `node tools/flow_standin.mjs`, then in another terminal:

```bash
FLOW_URL=http://127.0.0.1:4392 FLOW_API_KEY=standin-key npm run check-flow
```

The accuracy test needs photos of your own in `_agent-test/`. The files it needs are described at the top of [`scripts/score-agent.ts`](scripts/score-agent.ts). The labelling page uses `sips` to show iPhone photos, so that part needs a Mac.

Built with TypeScript, the Claude API and sharp. Inside the admin it uses Payload, Next.js and PostgreSQL.

## Credits

Minseo Kim decided what it should do and where the photos come from, labelled the test photos and chose the model from the results. AI coding tools wrote the code.
