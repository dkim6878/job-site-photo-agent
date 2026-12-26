'use client'

// Which 시공 현장 each 플로우 project belongs to (collections/FlowProjects.ts). A project nobody connected would lose all its
// photos without anyone noticing, so those with a post in the last 30 days (or none yet) are listed until someone
// connects or ignores them.
import { useRouter } from 'next/navigation'
import { useState } from 'react'

type Project = { id: string; title: string; site: string | null; lastPostAt: string | null }
type Site = { id: string; name: string }

const day = (iso: string) => new Date(iso).toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', timeZone: 'Asia/Seoul' })
const BUTTON = 'btn btn--size-medium btn--style-'

export function FlowProjects({ waiting, connected, ignored, sites }: { waiting: (Project & { suggested: string | null })[]; connected: Project[]; ignored: Project[]; sites: Site[] }) {
  const router = useRouter()
  const [picked, setPicked] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')

  const change = async (id: string, data: { site?: string | null; ignored?: boolean }) => {
    setBusy(true)
    setProblem('')
    const res = await fetch(`/api/flow-projects/${id}`, { method: 'PATCH', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }).catch(() => null)
    if (!res?.ok) setProblem('저장하지 못했습니다. 이미 다른 프로젝트에 연결된 현장일 수 있습니다. 화면을 새로 고친 뒤 다시 해 주세요.')
    setBusy(false)
    router.refresh()
  }

  if (!waiting.length && !connected.length && !ignored.length) return null
  return (
    <section className="nh-flow">
      {waiting.length > 0 && (
        <>
          <h3>현장에 연결되지 않은 플로우 프로젝트 {waiting.length}개</h3>
          <p>연결한 프로젝트의 사진만 들어옵니다. 연결하기 전에 올라온 사진은 가져오지 않습니다. 목록에 현장이 없으면 시공 현장에 초안으로 먼저 만들어 주세요.</p>
          <ul>
            {waiting.map(p => {
              const wanted = picked[p.id] ?? p.suggested ?? '', site = sites.some(s => s.id === wanted) ? wanted : ''   // it may have been taken since
              return (
                <li key={p.id}>
                  <span className="nh-flow__title">{p.title}{p.lastPostAt && <small> 마지막 글 {day(p.lastPostAt)}</small>}</span>
                  <select aria-label={`${p.title}의 현장`} value={site} onChange={e => setPicked({ ...picked, [p.id]: e.target.value })}>
                    <option value="">현장 고르기</option>
                    {sites.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                  <button type="button" className={`${BUTTON}primary`} disabled={busy || !site} onClick={() => change(p.id, { site })}>현장에 연결</button>
                  <button type="button" className={`${BUTTON}secondary`} disabled={busy} onClick={() => change(p.id, { ignored: true })}>무시</button>
                </li>
              )
            })}
          </ul>
        </>
      )}
      <p role="alert" className="nh-flow__problem">{problem}</p>
      {connected.length > 0 && (
        <details>
          <summary>연결된 프로젝트 {connected.length}개</summary>
          <ul>
            {connected.map(p => (
              <li key={p.id}>
                <span className="nh-flow__title">{p.title} → {p.site}</span>
                <button type="button" className={`${BUTTON}secondary`} disabled={busy} onClick={() => window.confirm(`「${p.site}」에 더 이상 새 사진이 들어오지 않습니다. 연결을 끊을까요?`) && change(p.id, { site: null })}>연결 끊기</button>
              </li>
            ))}
          </ul>
        </details>
      )}
      {ignored.length > 0 && (
        <details>
          <summary>무시한 프로젝트 {ignored.length}개</summary>
          <ul>
            {ignored.map(p => (
              <li key={p.id}>
                <span className="nh-flow__title">{p.title}</span>
                <button type="button" className={`${BUTTON}secondary`} disabled={busy} onClick={() => change(p.id, { ignored: false })}>무시 취소</button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}
