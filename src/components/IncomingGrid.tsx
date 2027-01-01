'use client'

// The 들어온 사진 list as large tiles, like 사진 보관함's (components/PhotoGrid.tsx), in place of Payload's table: which list,
// which site, and what to do with the ticked ones. It shows exactly what Payload's list has loaded, so its pages and
// sorting keep working below.
import { useListQuery } from '@payloadcms/ui'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { useState } from 'react'

import { answersFor, canApprove, CHOICES, choiceOf, editsInWords, inWords } from '../agent/rules'
import type { Trust } from '../agent/settings'
import type { IncomingPhoto } from '../payload-types'

const LISTS = [['check', '확인 필요'], ['candidate', '홈페이지 후보'], ['kept', '보관']] as const
const ALL = 'old,same,waiting'   // 전체 leaves out the ones with nothing to see
const CONFIRM = '고른 사진에 얼굴, 차량 번호, 주소, 서류가 보이지 않는 것을 확인하셨나요? 넣은 사진은 주소를 아는 사람이 볼 수 있습니다.'
const DONE: Partial<Record<IncomingPhoto['list'], string>> = { used: '초안에 넣음', skipped: '안 씀' }

function address(list: string | null, site: string): string {
  const query = new URLSearchParams(list ? { 'where[and][0][list][equals]': list } : { 'where[and][0][list][not_in]': ALL })
  if (site) query.set('where[and][1][site][equals]', site)
  return `/admin/collections/incoming-photos?${query}`
}

export function IncomingGrid({ sites, counts, trust }: { sites: { id: string; name: string }[]; counts: Record<string, number>; trust: Trust }) {
  const { data } = useListQuery()
  const router = useRouter()
  const query = [...useSearchParams()]
  const [ticked, setTicked] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [problems, setProblems] = useState<string[]>([])
  const [filled, setFilled] = useState<string[]>([])   // the sites photos were just added to

  const filter = (field: string) => query.find(([key]) => key.endsWith(`[${field}][equals]`))?.[1]
  const list = filter('list') ?? (query.some(([key]) => key.startsWith('where')) ? null : 'check')
  const site = filter('site') ?? ''
  const photos = (data?.docs ?? []) as IncomingPhoto[]
  const chosen = ticked.flatMap(id => photos.find(p => p.id === id) ?? [])   // only what is on screen now, in the order ticked
  const ready = chosen.every(p => canApprove(p, trust))

  async function send(what: 'skip' | 'approve', more: object = {}) {
    setBusy(true)
    setProblems([])
    setFilled([])
    setMessage(what === 'approve' ? `사진 ${chosen.length}장을 넣는 중입니다. 한 장에 몇 초씩 걸립니다.` : '')
    const res = await fetch(`/api/incoming-photos/${what}`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: chosen.map(p => p.id), ...more }) }).catch(() => null)
    const answer = await res?.json().catch(() => null)
    if (res?.ok) setTicked([])
    setBusy(false)
    router.refresh()
    return { ok: Boolean(res?.ok && answer), answer }
  }
  /** The menu on a tile: saved at once, as 「고치기」 and 저장 would, and sorted again by the server.
   *  shortcut: on Windows an arrow key on the closed menu saves at each step (Alt+↓ opens it first); add a save button if staff work by keyboard. */
  async function tag(photo: IncomingPhoto, choice: string) {
    setBusy(true)
    setProblems([])
    setFilled([])
    const res = await fetch(`/api/incoming-photos/${photo.id}`, { method: 'PATCH', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(answersFor(choice)) }).catch(() => null)
    const answer = await res?.json().catch(() => null), now = answer?.doc as IncomingPhoto | undefined
    setBusy(false)
    setMessage(!res?.ok || !now ? answer?.errors?.[0]?.message ?? '저장하지 못했습니다. 잠시 뒤 다시 해 주세요.'
      : `「${inWords(now)}」로 저장했습니다.${now.list === photo.list ? '' : ` 이제 「${LISTS.find(([value]) => value === now.list)?.[1] ?? '전체'}」에 있습니다.`}`)
    router.refresh()
  }
  const skip = async () => {
    const { ok, answer } = await send('skip'), left = chosen.length - (answer?.skipped ?? 0)
    setMessage(ok ? `${answer.skipped}장을 「안 씀」으로 옮겼습니다. 「전체」에서 다시 찾을 수 있습니다.${left ? ` ${left}장은 옮기지 못했습니다. 그 사이 초안에 들어갔을 수 있습니다.` : ''}` : '옮기지 못했습니다. 잠시 뒤 다시 해 주세요.')
  }
  const approve = async () => {
    if (!window.confirm(CONFIRM)) return
    const { ok, answer } = await send('approve', { confirmed: true })
    if (!ok) return setMessage(answer?.message ?? '넣었는지 확인하지 못했습니다. 잠시 뒤 이 화면을 새로 고쳐 확인해 주세요.')
    setMessage(answer.added ? `${answer.added}장을 초안에 넣었습니다. 미리 보기로 확인하고 게시해야 홈페이지에 나옵니다.` : '넣은 사진이 없습니다.')
    setProblems(answer.problems)
    setFilled(answer.sites)
  }

  return (
    <div className="nh-grid nh-grid--on nh-incoming">
      <div className="nh-incoming__bar">
        <nav aria-label="목록">
          {[...LISTS, [null, '전체'] as const].map(([value, name]) => (
            <Link key={name} href={address(value, site)} aria-current={list === value ? 'page' : undefined}>{name}{value && ` ${counts[value]}`}</Link>
          ))}
        </nav>
        <label>현장{' '}
          <select value={site} onChange={e => router.push(address(list, e.target.value))}>
            <option value="">전체</option>
            {sites.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
      </div>
      {!trust.warnings && <p className="nh-incoming__note">AI가 찾은 얼굴, 차량 번호, 주소는 가려 두었지만 놓친 것이 있을 수 있습니다. 쓰기 전에 사진을 눌러 원본 크기로 직접 확인해 주세요.</p>}
      <ul className="nh-incoming__tiles">
        {photos.map(photo => {
          const name = sites.find(s => s.id === photo.site)?.name ?? '현장 없음'
          const open = `/admin/collections/incoming-photos/${photo.id}`, picture = <img src={`/api/incoming-photos/${photo.id}/copy`} alt="" loading="lazy" />
          const waits = photo.list === 'check' || photo.list === 'candidate'
          return (
            <li key={photo.id}>
              {photo.hash ? <a href={`/api/incoming-photos/${photo.id}/large`} target="_blank" rel="noreferrer" aria-label={`${name}, ${inWords(photo)} 원본 크기로 보기`}>{picture}</a>
                : <Link href={open} tabIndex={-1} aria-hidden>{picture}</Link>}
              <strong>{name}</strong>
              {waits && photo.hash ? (
                <select aria-label={`${name}, 무엇을 찍은 사진인지`} value={choiceOf(photo)} disabled={busy} onChange={e => tag(photo, e.target.value)}>
                  {!choiceOf(photo) && <option value="" disabled>{inWords(photo)}?</option>}
                  {CHOICES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              ) : <span>{inWords(photo)}</span>}
              {editsInWords(photo) && <span>{editsInWords(photo)}</span>}
              {(photo.reason || DONE[photo.list]) && <span className="nh-incoming__reason">{photo.reason || DONE[photo.list]}</span>}
              <div>
                {waits && (
                  <label><input type="checkbox" checked={ticked.includes(photo.id)} onChange={e => setTicked(e.target.checked ? [...ticked, photo.id] : ticked.filter(id => id !== photo.id))} /> 고르기</label>
                )}
                <Link href={open} aria-label={`${name}, ${inWords(photo)} 고치기`}>고치기</Link>
              </div>
            </li>
          )
        })}
      </ul>
      <div role="status" className="nh-incoming__result">
        {message && <p>{message}</p>}
        {problems.length > 0 && <ul>{problems.map((text, i) => <li key={i}>{text}</li>)}</ul>}
        {filled.map(id => <Link key={id} href={`/admin/collections/sites/${id}`}>{sites.find(s => s.id === id)?.name} 열기</Link>)}
      </div>
      {chosen.length > 0 && (
        <div className="nh-incoming__actions">
          <button type="button" className="btn btn--style-primary btn--size-medium" disabled={busy || !ready} aria-describedby={ready ? undefined : 'nh-not-ready'} onClick={approve}>고른 {chosen.length}장을 홈페이지 초안에 넣기</button>
          <button type="button" className="btn btn--style-secondary btn--size-medium" disabled={busy} onClick={skip}>고른 {chosen.length}장 안 씀</button>
          {!ready && <p id="nh-not-ready">「확인 필요」 사진이 있어 초안에 넣을 수 없습니다. 사진 아래 메뉴에서 맞는 것을 고른 뒤 넣어 주세요.</p>}
        </div>
      )}
    </div>
  )
}
