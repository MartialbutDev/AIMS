export interface DocumentDeadline {
  document_type: string
  label: string
  due_date: string
  individual: boolean
  status: string
  urgency: 'due_soon' | 'overdue' | null
}

export function deadlineStatus(item: DocumentDeadline) {
  const status = ({ missing: 'Missing', pending: 'Pending review', rejected: 'Needs correction', approval_revoked: 'Needs correction',
    verified: 'Approved', awaiting_acceptance: 'Awaiting company acceptance' } as Record<string, string>)[item.status] ?? 'Check document status'
  const urgency = item.urgency === 'overdue' ? 'Overdue' : item.urgency === 'due_soon' ? 'Due soon' : null
  return urgency ? `${status} · ${urgency}` : status
}

export const deadlineDate = (value: string) => new Intl.DateTimeFormat('en-PH', {
  dateStyle: 'medium', timeZone: 'Asia/Manila',
}).format(new Date(value + 'T12:00:00Z'))
