'use client'

// The photo itself at the top of a 들어온 사진 entry (collections/IncomingPhotos.ts), from the server's private copy.
import { useDocumentInfo } from '@payloadcms/ui'
import { useState } from 'react'

export function IncomingPhoto() {
  const { id, savedDocumentData } = useDocumentInfo()
  const [missing, setMissing] = useState(false)
  if (!id) return null
  if (missing) return <p>사진을 보여 드릴 수 없습니다. 열지 못한 사진이거나, 1년이 지나 지워진 사진입니다. 플로우에서 확인해 주세요. 열지 못한 사진은 「위 내용이 맞습니다」를 누르고 저장하면 한 번 더 열어 봅니다.</p>
  return (
    <>
      <img className="nh-incoming__photo" src={`/api/incoming-photos/${id}/copy?saved=${savedDocumentData?.updatedAt ?? ''}`} alt="플로우에 올라온 현장 사진" onError={() => setMissing(true)} />
      <p><a href={`/api/incoming-photos/${id}/large`} target="_blank" rel="noreferrer">원본 크기로 보기</a> (몇 초 걸립니다. 홈페이지에 올라가는 크기라, 작게 나온 차량 번호나 서류도 보입니다.)</p>
    </>
  )
}
