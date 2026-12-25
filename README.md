# Job-site photo agent

Sorts the photos a homebuilder's crew takes at building sites, and puts the ones worth showing into website drafts. A person approves every photo first, and nothing is published by the program.

It's built for Nature Housing, my family's homebuilding company in Korea.

**Where it stands (December 2026):** it sorts real job-site photos and puts them in website drafts in testing. It isn't connected to the company's work app yet, and staff aren't using it yet.

## The problem

The crew already posts photos in Flow (플로우), the work app the company uses. Getting one onto the website means finding it, working out what it shows, downloading it, uploading it and tagging it.

The crew shouldn't have to learn anything new. They keep posting where they always have, and the agent reads from there.

## How it works

```mermaid
flowchart TD
    A[Crew posts photos in Flow] --> B[Every 10 minutes: find new photos,<br>keep a small private copy]
    B --> C[Claude answers six fixed questions<br>about each photo]
    C --> D{Plain code sorts it}
    D -->|a face, number plate, address or paperwork,<br>a 3D render, or too blurry| E[Kept out]
    D -->|the AI isn't sure, or it looks finished<br>on a site still being built| F[A person checks]
    D -->|everything else| G[Could go on the website]
    F -->|corrected| D
    G --> H[A person opens it and approves]
    H --> I[Website draft]
    I --> J[A person publishes]
```

- **The AI only answers questions.** Is this a real photo of the building? Is what it shows finished? Which room? Which build stage? Is anything private in view? Is it clear enough? It picks from fixed answers and can't do anything else.
- **Code decides what happens next,** in a fixed order, so the same answers always lead to the same place ([`rules.ts`](src/agent/rules.ts)).
- **It only reads from Flow.** It never posts, changes or deletes anything there.
- **It picks up where it stopped.** Each photo is written down before anything is done with it, so an outage or a restart doesn't lose any ([`round.ts`](src/agent/round.ts)).

## How accurate it is

I labelled 220 photos from Flow by hand. Another 233 came from the company's old website, which had already filed them by build stage. Some of each were for practice, and the scores below come only from the rest. The pass marks were set before the test.

| | Opus 5.6 | Sonnet 5.6 | Haiku 5.5 |
|---|---|---|---|
| Unfinished work called finished (pass: at most 1 of 80) | 0 of 80 | 0 of 80 | 0 of 80 |
| The same, on photos from the old website | 11 of 200 | 12 of 200 | 11 of 200 |
| Finished work recognized | 25 of 49 | 24 of 49 | 22 of 49 |
| Finished work called unfinished | 19 of 49 | 19 of 49 | 26 of 49 |
| 3D renders kept out | 20 of 20 | 20 of 20 | 20 of 20 |
| Build stage right (pass: 85%) | 128 of 184 (**70%, fail**) | 119 of 182 (**65%, fail**) | 119 of 200 (**60%, fail**) |
| Cost per 1,000 photos | $14.60 | $8.70 | $0.36 |

What that led to:

- **It runs on Sonnet.** It did about as well as Opus on the parts that are switched on, for 60% of the price.
- **Build stages are switched off.** The AI's answer isn't used, and staff pick the stage.
- **It leans towards "unfinished".** It finds only about half of the finished photos by itself. The rest wait for a person or need correcting.
- **A photo that looks finished on a site still being built always waits for a person,** whatever the AI says. The 0 of 80 flatters it: the 12 it got wrong on the old website's photos were all late-stage rooms (tiling, lighting, clean-up), and some of those do look finished.

"Can't tell" isn't counted as a wrong build stage. The answer key is my own labels and the old website's stages, and nobody else has checked either.

In a run of the whole process with 12 real photos, all 12 were sorted within about a minute. Of five finished ones, it got three right, called one unfinished and left one for a person. It called all five unfinished ones unfinished, though it held two of them back because workers were in view, and it kept out both 3D renders.

## What isn't tested

- **The real Flow.** The company's key hasn't been issued yet. It's been tested against a [stand-in](tools/flow_standin.mjs) made from Flow's documentation, and what the documentation leaves open is listed at the top of that file.
- **Faces, number plates, addresses and paperwork.** The AI warns about them, but I haven't measured how many it misses. The screen says so, and staff have to confirm they've looked before a photo goes into a draft.

## What's here

The company's website and its staff admin are private, so this is only the agent.

| Runs on its own | |
|---|---|
| [`src/agent/look.ts`](src/agent/look.ts) | The questions, and the call to Claude |
| [`src/agent/rules.ts`](src/agent/rules.ts) | What happens after the AI answers |
| [`src/agent/flow.ts`](src/agent/flow.ts) | Reading photos out of Flow |
| [`src/agent/copies.ts`](src/agent/copies.ts) | The small private copies, with the location data taken out |
| [`scripts/score-agent.ts`](scripts/score-agent.ts), [`tools/agent_label.mjs`](tools/agent_label.mjs) | The accuracy test, and the page I labelled photos on |

| Needs the company's admin (to read, not run) | |
|---|---|
| [`src/agent/round.ts`](src/agent/round.ts), [`timer.ts`](src/agent/timer.ts), [`mail.ts`](src/agent/mail.ts) | One round of work, when it runs, and its e-mails |
| [`src/agent/approve.ts`](src/agent/approve.ts) | Putting approved photos in a draft |
| [`src/collections`](src/collections), [`src/components`](src/components) | What's stored, and the staff screens (in Korean) |

The test photos aren't here because they show customers' homes.

## Run it

Needs Node.js 22.13 or newer.

```bash
npm install
npm test       # 48 tests, no key needed
```

To try it on your own photos, sign in with `ant auth login` or set `ANTHROPIC_API_KEY` ([how to install `ant`](https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart)). The photos are sent to Anthropic, and each costs about a cent.

```bash
npm run try -- photo.jpg
```

Another 61 checks of the whole process run inside the admin, with the stand-in Flow and a made-up AI.

Built with TypeScript, the Claude API and sharp. Inside the admin it uses Payload, Next.js and PostgreSQL.

## Credits

Minseo Kim decided what it should do and where the photos come from, labelled the test photos and chose the model from the results. AI coding tools wrote the code.
