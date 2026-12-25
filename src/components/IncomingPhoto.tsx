'use client'

// The photo itself at the top of a 들어온 사진 entry (collections/IncomingPhotos.ts), from the server's private copy.
import { useDocumentInfo } from '@payloadcms/ui'
import { useState } from 'react'

export function IncomingPhoto() {
  const { id } = useDocumentInfo()
  const [missing, setMissing] = useState(false)
  if (!id) return null
  if (missing) return <p>사진을 보여 드릴 수 없습니다. 열지 못한 사진이거나, 1년이 지나 지워진 사진입니다. 플로우에서 확인해 주세요.</p>
  return <img className="nh-incoming__photo" src={`/api/incoming-photos/${id}/copy`} alt="플로우에 올라온 현장 사진" onError={() => setMissing(true)} />
}
