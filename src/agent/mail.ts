import type { Payload } from 'payload'

import { staffEmails } from '../alert'
import { AGENT } from './settings'

// The photo agent's two e-mails, to the addresses that already get 문의 alerts. Like those, they carry a count and a
// link, never a photo or a name. Each returns false when it couldn't be sent, so it is tried again ten minutes later.

const link = (list: string) => `${process.env.SERVER_URL ?? 'http://localhost:4175'}/admin/collections/incoming-photos?where[list][equals]=${list}`

async function send(payload: Payload, subject: string, text: string): Promise<boolean> {
  const to = staffEmails()
  if (!to.length) { payload.logger.warn(`사진 정리: ALERT_EMAILS가 비어 있어 메일을 보내지 않음: ${subject}`); return true }
  try {
    await payload.sendEmail({ to, subject: `[네이처하우징] ${subject}`, text })
    return true
  } catch (error) {
    payload.logger.error(error)
    return false
  }
}

/** Once a day, only when there are new photos to choose from since the last one. */
export async function mailSummary(payload: Payload, since: Date): Promise<boolean> {
  const list = AGENT.candidates ? 'candidate' : 'check'
  const { totalDocs } = await payload.count({ collection: 'incoming-photos', where: { and: [{ list: { equals: list } }, { lookedAt: { greater_than: since.toISOString() } }] } })
  if (!totalDocs) return true
  const what = AGENT.candidates ? '홈페이지에 쓸 만한 새 사진' : '확인이 필요한 새 사진'
  return send(payload, `${what} ${totalDocs}장`, `플로우에 올라온 현장 사진 중 ${what}이 ${totalDocs}장 있습니다.\n\n관리자 화면의 「들어온 사진」에서 골라 주세요:\n${link(list)}\n\n사진은 직원이 고르고 게시하기 전에는 홈페이지에 나오지 않습니다.`)
}

export const mailAlarm = (payload: Payload): Promise<boolean> =>
  send(payload, '사진 정리가 하루 넘게 되지 않고 있습니다', `플로우의 현장 사진을 정리하는 프로그램이 24시간 넘게 제대로 끝나지 못했습니다. 일부 현장만 안 되는 것일 수도 있습니다.\n\n홈페이지와 문의 접수에는 영향이 없고, 사진도 플로우에 그대로 있습니다. 다시 되면 밀린 사진부터 이어서 정리합니다.\n\n이 메일이 내일도 오면 개발 담당에게 전해 주세요.\n${link('check')}`)
