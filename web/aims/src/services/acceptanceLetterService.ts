import { apiRequest, apiRequestBlob } from './apiClient'

export interface AcceptanceLetterState {
  status: 'missing' | 'pending' | 'verified' | 'rejected'
  submission_id: string | null
  group_copy?: boolean
  review_notes: string | null
}

export const acceptanceLabels = { missing: 'Awaiting acceptance letter', pending: 'Pending review', verified: 'Verified', rejected: 'Replacement needed' }

const base = (id: string) => `/api/v1/applications/${encodeURIComponent(id)}/acceptance-letter`

export function uploadAcceptanceLetter(id: string, file: File) {
  const body = new FormData()
  body.set('file', file)
  return apiRequest<AcceptanceLetterState>(base(id), { method: 'POST', body })
}

export function acceptApplicantsWithLetter(applicationIds: string[], file: File) {
  const body = new FormData()
  for (const id of applicationIds) body.append('application_ids', id)
  body.set('file', file)
  return apiRequest<{ count: number; submission_id: string }>('/api/v1/applications/batch-acceptance-letter', { method: 'POST', body })
}

export function reviewAcceptanceLetter(id: string, submission_id: string, decision: 'verified' | 'rejected', notes: string) {
  return apiRequest<AcceptanceLetterState>(base(id) + '/review', {
    method: 'POST', body: JSON.stringify({ submission_id, decision, notes }),
  })
}

export async function downloadAcceptanceLetter(id: string) {
  const blob = await apiRequestBlob(base(id) + '/file')
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = 'company-acceptance-letter.pdf'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}
