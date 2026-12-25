import type { CollectionConfig } from 'payload'

import { logChanges, logReads } from '../audit'

const locked = { update: () => false }

// The 플로우 projects the photo agent (src/agent/) knows of, and which 시공 현장 each belongs to. Only connected ones are
// read for photos. Kept here and not on the 시공 현장 page, where restoring an old version would quietly disconnect the
// site. The agent fills the list in; staff connect or ignore a project on the 들어온 사진 screen
// (components/FlowProjects.tsx). A project's title holds a customer's name, so it stays inside the admin.
export const FlowProjects: CollectionConfig = {
  slug: 'flow-projects',
  labels: { singular: '플로우 프로젝트', plural: '플로우 프로젝트' },
  admin: { hidden: true, useAsTitle: 'title' },
  access: { create: () => false, delete: () => false },   // reading and connecting: signed-in staff
  hooks: {
    afterOperation: [logReads],
    beforeChange: [
      ({ data, originalDoc }) => {
        // Newly connected: the next round first lists the photos already there as old ones.
        if (data.site !== undefined && data.site !== originalDoc?.site) Object.assign(data, { listedAt: null, connectedAt: new Date().toISOString() })
        return data
      },
    ],
    afterChange: [
      logChanges,
      // Connected to the wrong site at first: its photos move to the right one with it, but for those already in a draft.
      async ({ doc, previousDoc, req }) => {
        const id = (site: unknown) => (site && typeof site === 'object' ? (site as { id: string }).id : site)
        if (id(doc.site) && id(previousDoc?.site) !== id(doc.site))
          await req.payload.update({
            collection: 'incoming-photos', data: { site: id(doc.site) as string }, context: { agent: true }, req,
            where: { and: [{ projectId: { equals: doc.projectId } }, { list: { not_equals: 'used' } }] },
          })
        return doc
      },
    ],
  },
  fields: [
    { name: 'projectId', label: '플로우 번호', type: 'text', required: true, unique: true, index: true, access: locked },
    { name: 'title', label: '이름', type: 'text', access: locked },
    { name: 'site', label: '현장', type: 'relationship', relationTo: 'sites', unique: true },
    { name: 'ignored', label: '무시', type: 'checkbox', defaultValue: false },
    { name: 'lastPostAt', label: '마지막 글', type: 'date', access: locked },
    { name: 'connectedAt', type: 'date', access: locked, admin: { hidden: true } },   // photos posted before this are old
    { name: 'listedAt', type: 'date', access: locked, admin: { hidden: true } },      // when those were noted
  ],
}
