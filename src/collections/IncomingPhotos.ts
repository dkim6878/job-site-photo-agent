import { createHash } from 'node:crypto'

import { addDataAndFileToRequest, APIError, type CollectionConfig, type Endpoint, type Field, type Payload, type PayloadRequest } from 'payload'

import { approve } from '../agent/approve'
import { readCopy, smallCopy } from '../agent/copies'
import { isEdited } from '../agent/edits'
import { companyFlow } from '../agent/flow'
import type { Look } from '../agent/look'
import { fetchOriginal, MOST_TRIES } from '../agent/round'
import { editsOf, lookOf, sortPhoto, WARNING_LABELS } from '../agent/rules'
import { AGENT } from '../agent/settings'
import { logChanges, logReads } from '../audit'
import type { IncomingPhoto } from '../payload-types'
import { photoTurn } from '../queue'
import { ROOMS, STAGES } from '../stages'

// Photos the agent (src/agent/) found in 플로우, with the AI's answers and the list each was sorted into. They can show
// customers' details, so only signed-in staff see them (never the website's key), and opening them goes in the 접속 기록.
// The small copy is on the server's own disk (agent/copies.ts); the original stays in 플로우 until a photo is approved.

const UNSURE = { label: '모르겠음', value: 'unsure' }
const locked = { update: () => false }
const kept = (name: string, type: 'text' | 'date' | 'number' | 'json', more: object = {}) =>
  ({ name, type, access: locked, admin: { hidden: true }, ...more }) as Field

/** The lists a photo can still be sorted between. From the others (waiting, used, old, same) nothing moves it. */
const OPEN = ['check', 'candidate', 'kept', 'skipped']
export const isOpen = (photo: Pick<IncomingPhoto, 'list'>) => OPEN.includes(photo.list)

/** Where a photo of this site goes. The site's 공사 상태 is the published one: that is what its page shows. */
export async function listFor(payload: Payload, site: IncomingPhoto['site'], look: Look | null, byPerson: boolean, req?: PayloadRequest) {
  const id = typeof site === 'object' ? site?.id : site
  const found = id ? await payload.findByID({ collection: 'sites', id, depth: 0, disableErrors: true, select: { state: true }, req }) : null
  const sorted = sortPhoto(look, { siteDone: found?.state === 'done', byPerson }, AGENT)
  return found || sorted.list !== 'candidate' ? sorted : { list: 'check' as const, reason: '현장이 지워짐' }
}

/** Payload's own saving, in turn (queue.ts). A collection's endpoints come before Payload's, which are added after them. */
export const savingInTurn: Endpoint[] = ['/', '/:id'].map(path => ({
  path, method: 'patch',
  handler: async req => {
    if (!isStaff(req)) return say('로그인해 주세요.', 401)
    // What they sent is read before their turn: over a line that stalls it would hold up everyone else. It can be read
    // only once, so Payload is shown there is nothing left to read.
    await addDataAndFileToRequest(req)
    Object.defineProperty(req, 'body', { value: null })
    return photoTurn(async () => {
      const { endpoints } = req.payload.collections[req.routeParams!.collection as 'incoming-photos'].config
      return (endpoints || []).filter(e => e.path === path && e.method === 'patch').at(-1)!.handler(req)
    })
  },
}))

const isStaff = (req: PayloadRequest) => req.user?.collection === 'users'
const say = (message: string, status: number) => Response.json({ message }, { status })

const picture = (data: Buffer) => new Response(new Uint8Array(data), { headers: { 'Content-Type': 'image/webp', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } })

const copy: Endpoint = {
  path: '/:id/copy', method: 'get',
  handler: async req => {
    if (!isStaff(req)) return say('로그인해 주세요.', 401)
    const id = String(req.routeParams?.id), data = await readCopy(id).catch(() => null)
    if (!data) return say('사진이 없습니다.', 404)
    // As it would go on the website. The copy itself is kept unedited, so an edit can still be changed. (Without req: a
    // tile in a list isn't someone opening the photo, 접속 기록.)
    const photo = await req.payload.findByID({ collection: 'incoming-photos', id, depth: 0, select: { blurs: true, tilt: true } })
    return picture(isEdited(editsOf(photo)) ? await smallCopy(data, 1280, editsOf(photo)) : data)
  },
}

/** 원본 크기로 보기: as large, and with the same edits, as 사진 보관함 would make it public (agent/approve.ts), fetched from 플로우 each time. A
 *  number plate or a document too small to read in the copy can be read here. */
const large: Endpoint = {
  path: '/:id/large', method: 'get',
  handler: async req => {
    if (!isStaff(req)) return say('로그인해 주세요.', 401)
    const photo = await req.payload.findByID({ collection: 'incoming-photos', id: String(req.routeParams?.id), depth: 0, req }).catch(() => null)
    if (!photo?.hash || !process.env.FLOW_API_KEY) return say('사진이 없습니다.', 404)
    const original = await fetchOriginal(companyFlow(), photo).catch(() => null)
    if (original && createHash('sha256').update(original).digest('hex') !== photo.hash) return say('플로우의 사진이 그 사이 다른 사진으로 바뀌었습니다. 이 사진은 초안에 넣을 수 없습니다.', 409)
    const data = original && await smallCopy(original, 3840, editsOf(photo)).catch(() => null)
    return data ? picture(data) : say('플로우에서 사진을 가져오지 못했습니다. 잠시 뒤 다시 해 주세요.', 502)
  },
}

/** What a staff member sent about some photos, or null if it isn't as it should be. */
async function chosen(req: PayloadRequest): Promise<{ ids: string[]; confirmed?: unknown } | null> {
  const body = await Promise.resolve(req.json?.()).catch(() => null)
  const ids = body?.ids
  return Array.isArray(ids) && ids.length > 0 && ids.length <= 100 && ids.every(id => typeof id === 'string') ? body : null
}

// shortcut: 30 at a time, as the web server gives up on an answer after five minutes (approve.ts stops in time and says what is left); answer at once and work on if staff need more.
const AT_ONCE = 30

/** 홈페이지 초안에 넣기 (agent/approve.ts). `confirmed`: the person has checked that nothing private shows. */
const add: Endpoint = {
  path: '/approve', method: 'post',
  handler: async req => {
    if (!isStaff(req)) return say('로그인해 주세요.', 401)
    const sent = await chosen(req)
    if (sent?.confirmed !== true) return say('잘못된 요청입니다.', 400)
    if (sent.ids.length > AT_ONCE) return say(`한 번에 ${AT_ONCE}장까지 넣을 수 있습니다.`, 400)
    if (!process.env.FLOW_API_KEY) return say('플로우가 연결되어 있지 않습니다.', 400)
    return Response.json(await approve(req, sent.ids, companyFlow()))
  },
}

/** 안 씀: out of the lists, until someone corrects it. */
const skip: Endpoint = {
  path: '/skip', method: 'post',
  handler: async req => {
    if (!isStaff(req)) return say('로그인해 주세요.', 401)
    const ids = (await chosen(req))?.ids
    if (!ids) return say('잘못된 요청입니다.', 400)
    const { docs } = await photoTurn(() => req.payload.update({
      collection: 'incoming-photos', data: { list: 'skipped' }, context: { agent: true }, req,
      where: { and: [{ id: { in: ids } }, { list: { in: OPEN } }] },
    }))
    return Response.json({ skipped: docs.length })
  },
}

export const IncomingPhotos: CollectionConfig = {
  slug: 'incoming-photos',
  labels: { singular: '들어온 사진', plural: '들어온 사진' },
  admin: {
    group: '홈페이지 목록',
    hidden: () => !process.env.FLOW_API_KEY,   // no key: the agent is off (agent/timer.ts)
    defaultColumns: ['site', 'list', 'reason', 'finished', 'shows', 'stage', 'postedAt'],
    listSearchableFields: ['reason'],
    // Opens on 확인 필요; the links above the photos (components/IncomingGrid.tsx) choose another list.
    baseFilter: ({ req }) => (req.query?.where ? null : { list: { equals: 'check' } }),
    components: { beforeListTable: ['/components/IncomingList#IncomingList'] },
    description: '플로우에 올라온 현장 사진을 AI가 살펴보고 나눠 둔 것입니다. 직원만 볼 수 있고, 여기 있는 것만으로는 홈페이지에 나오지 않습니다. 1년이 지나면 저절로 지워집니다.',
  },
  defaultSort: '-postedAt',
  disableDuplicate: true,
  disableBulkEdit: true,
  access: { create: () => false, delete: () => false },   // reading and correcting: signed-in staff
  endpoints: [copy, large, add, skip, ...savingInTurn],
  hooks: {
    afterOperation: [logReads],
    afterChange: [logChanges],
    beforeChange: [
      // A person's correction sorts the photo again. The program's own changes (context.agent) say where it goes themselves.
      async ({ data, operation, originalDoc, req }) => {
        if (operation !== 'update' || req.context.agent) return data
        if (!isOpen(originalDoc)) throw new APIError('이 사진은 이미 처리되어 고칠 수 없습니다.', 400, null, true)
        // Never opened, so nobody has seen it and there is nothing to correct: it gets one more try.
        if (!originalDoc.hash) return { ...data, building: null, finished: null, shows: null, stage: null, clear: null, confirmed: false, list: 'waiting', reason: null, tries: MOST_TRIES }
        const photo = { ...originalDoc, ...data }
        const by = (req.user as { name?: string; email?: string } | null)
        return {
          ...data, checkedBy: by?.name || by?.email || '',
          ...(await listFor(req.payload, photo.site, lookOf(photo), true, req)),
        }
      },
    ],
  },
  fields: [
    { name: 'view', type: 'ui', admin: { components: { Field: '/components/IncomingPhoto#IncomingPhoto' } } },
    { name: 'site', label: '현장', type: 'relationship', relationTo: 'sites', index: true, access: locked, admin: { readOnly: true } },
    {
      name: 'list', label: '목록', type: 'select', required: true, defaultValue: 'waiting', index: true, access: locked, admin: { readOnly: true },
      options: [
        { label: '살펴보는 중', value: 'waiting' }, { label: '확인 필요', value: 'check' }, { label: '홈페이지 후보', value: 'candidate' }, { label: '보관', value: 'kept' },
        { label: '초안에 넣음', value: 'used' }, { label: '안 씀', value: 'skipped' }, { label: '연결 전 사진', value: 'old' }, { label: '같은 사진', value: 'same' },
      ],
    },
    { name: 'reason', label: '이유', type: 'text', access: locked, admin: { readOnly: true, condition: data => !!data?.reason } },
    {
      name: 'warnings', label: '보이면 안 되는 것', type: 'select', hasMany: true, access: locked,
      options: Object.entries(WARNING_LABELS).map(([value, label]) => ({ value, label })),
      admin: { readOnly: true, condition: data => !!data?.warnings?.length, description: '저절로 가리지 못한 것입니다. 이 표시는 여기서 지울 수 없습니다. 쓰려면 플로우에서 내려받아 가린 뒤 사진 보관함에 올려 주세요.' },
    },
    { name: 'building', label: '건물을 찍은 사진인가요?', type: 'select', options: [{ label: '예', value: 'yes' }, { label: '아니요', value: 'no' }, UNSURE] },
    { name: 'finished', label: '사진에 보이는 곳이 다 끝났나요?', type: 'select', options: [{ label: '완공', value: 'finished' }, { label: '공사 과정', value: 'progress' }, UNSURE], admin: { description: '남은 일이 하나도 없을 때만 완공입니다. 보호 필름, 공구, 자재, 비계가 보이면 공사 과정입니다.' } },
    { name: 'shows', label: '어디인가요?', type: 'select', options: [...ROOMS.map(v => ({ label: v, value: v })), UNSURE], admin: { condition: data => data?.finished === 'finished' } },
    { name: 'stage', label: '공정 단계', type: 'select', options: [...STAGES.map(([value, label]) => ({ value, label })), UNSURE, { label: '없음', value: 'none' }], admin: { condition: data => data?.finished === 'progress' } },
    { name: 'clear', label: '홈페이지에 쓸 만큼 또렷한가요?', type: 'select', options: [{ label: '예', value: 'yes' }, { label: '아니요', value: 'no' }] },
    {
      name: 'tilt', label: '기울기 바로잡기 (도)', type: 'number', min: -6, max: 6,
      admin: { step: 0.25, description: '사진 속 벽과 기둥이 오른쪽으로 기운 각도입니다(왼쪽이면 음수). 그만큼 돌려서 보여 드리고, 보이는 그대로 초안에 들어갑니다. 잘못 돌렸으면 0으로 고치고 저장하세요.' },
    },
    // Lets staff save when every answer is already right: the 저장 button stays off until something changes.
    { name: 'confirmed', label: '위 내용이 맞습니다', type: 'checkbox', defaultValue: false },
    { name: 'checkedBy', label: '확인한 직원', type: 'text', access: locked, admin: { readOnly: true, condition: data => !!data?.checkedBy } },
    { name: 'postedAt', label: '플로우에 올린 때', type: 'date', access: locked, admin: { readOnly: true } },
    { name: 'photo', label: '사진 보관함', type: 'relationship', relationTo: 'media', access: locked, admin: { readOnly: true, condition: data => !!data?.photo } },
    kept('attachId', 'text', { required: true, unique: true, index: true }),
    kept('postId', 'text', { required: true }),
    kept('projectId', 'text', { required: true }),
    kept('hash', 'text', { index: true }),
    kept('blurs', 'json'),   // where faces, number plates and addresses are blurred (agent/edits.ts)
    kept('firstAnswer', 'json'),   // the AI's own answer, kept beside any correction so its error rate can be counted
    kept('tries', 'number', { defaultValue: 0 }),
    kept('lookedAt', 'date', { index: true }),
  ],
}
