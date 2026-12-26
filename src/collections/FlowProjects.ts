import type { CollectionConfig } from 'payload'

import { lookOf } from '../agent/rules'
import { logChanges, logReads } from '../audit'
import { isOpen, listFor, savingInTurn } from './IncomingPhotos'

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
  endpoints: savingInTurn,
  hooks: {
    afterOperation: [logReads],
    beforeChange: [
      ({ data, originalDoc }) => {
        if (data.site === undefined || data.site === originalDoc?.site) return data
        const now = new Date().toISOString()
        if (!data.site) return { ...data, listedAt: now }
        if (originalDoc?.site) return data   // straight from one site to another: reading just goes on
        // Newly connected: the next round first lists the photos already there as old ones. Within a day of being
        // disconnected it is the wrong site being put right, and what was posted in between isn't old.
        const again = originalDoc?.connectedAt && originalDoc.listedAt && Date.now() - Date.parse(originalDoc.listedAt) < 24 * 3600_000
        return { ...data, listedAt: null, ...(!again && { connectedAt: now }) }
      },
    ],
    afterChange: [
      logChanges,
      // Connected to the wrong site at first: its photos move to the right one with it, but for those already in a draft.
      // They are sorted again, as the two sites' 공사 상태 can differ.
      async ({ doc, previousDoc, req }) => {
        const id = (site: unknown) => (site && typeof site === 'object' ? (site as { id: string }).id : site) as string | null | undefined
        const site = id(doc.site)
        if (!site || id(previousDoc?.site) === site) return doc
        const { docs } = await req.payload.find({   // without req: this isn't someone opening them (접속 기록)
          collection: 'incoming-photos', pagination: false, depth: 0,
          where: { and: [{ projectId: { equals: doc.projectId } }, { list: { not_equals: 'used' } }, { site: { not_equals: site } }] },
        })
        for (const photo of docs) {
          const sorted = photo.list === 'same' ? { list: 'waiting' as const, tries: 0, hash: null }   // what it repeats may stay behind, in the old site's draft; no hash, as it has no copy yet
            : isOpen(photo) && photo.list !== 'skipped' && photo.building && await listFor(req.payload, site, lookOf(photo), Boolean(photo.checkedBy), req)
          await req.payload.update({ collection: 'incoming-photos', id: photo.id, data: { site, ...sorted }, context: { agent: true }, req })
        }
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
    { name: 'listedAt', type: 'date', access: locked, admin: { hidden: true } },      // when those were noted, or when the project was disconnected
  ],
}
