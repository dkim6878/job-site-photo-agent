// Above the 들어온 사진 list (collections/IncomingPhotos.ts): the 플로우 projects nobody has connected yet
// (components/FlowProjects.tsx), then the photos as tiles (components/IncomingGrid.tsx). Read on the server each time the
// list opens or changes.
import type { Payload } from 'payload'

import { suggestSite } from '../agent/rules'
import { AGENT } from '../agent/settings'
import type { User } from '../payload-types'
import { FlowProjects } from './FlowProjects'
import { IncomingGrid } from './IncomingGrid'

const LISTS = ['check', 'candidate', 'kept'] as const

export async function IncomingList({ payload, user }: { payload: Payload; user: User }) {
  const recent = new Date(Date.now() - 30 * 24 * 3600_000).toISOString()
  const [sites, projects, ...counts] = await Promise.all([
    payload.find({ collection: 'sites', draft: true, pagination: false, depth: 0, select: { name: true, slug: true }, sort: 'name' }),
    // As the signed-in staff member, so the 접속 기록 notes it: these titles hold customers' names.
    payload.find({ collection: 'flow-projects', pagination: false, depth: 0, sort: '-lastPostAt', user, overrideAccess: false }),
    ...LISTS.map(list => payload.count({ collection: 'incoming-photos', where: { list: { equals: list } } })),
  ])
  // Two sites can have the same name: those also show the end of their page's address.
  const names = sites.docs.map(({ id, name, slug }) => ({ id, name: `${name || '이름 없는 현장'}${sites.docs.some(s => s.id !== id && s.name === name) ? ` (${slug})` : ''}` }))
  const taken = new Set(projects.docs.map(p => p.site))
  const free = names.filter(s => !taken.has(s.id))
  const all = projects.docs.map(p => ({ id: p.id, title: p.title || `플로우 ${p.projectId}번`, site: names.find(s => s.id === p.site)?.name ?? null, ignored: !!p.ignored, lastPostAt: p.lastPostAt ?? null }))

  return (
    <>
      <FlowProjects
        waiting={all.filter(p => !p.site && !p.ignored && (!p.lastPostAt || p.lastPostAt > recent)).map(p => ({ ...p, suggested: suggestSite(p.title, free) }))}
        connected={all.filter(p => p.site)}
        ignored={all.filter(p => !p.site && p.ignored)}
        sites={free}
      />
      <IncomingGrid sites={names} counts={Object.fromEntries(LISTS.map((list, i) => [list, counts[i].totalDocs]))} trust={AGENT} />
    </>
  )
}
