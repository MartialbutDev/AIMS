import { ActionResultDialog } from './ActionResultDialog'
import type { DocumentUploadOutcome } from './studentHooks'

const outcomes = {
  verified: { title: 'Document approved', message: 'Your document is approved.' },
  pending: { title: 'Pending review', message: 'Your coordinator will review your document.' },
  rejected: { title: 'Document rejected', message: 'Check the review feedback and upload a corrected copy.' },
} as const

export function DocumentUploadDialog({ outcome, onClose }: { outcome: DocumentUploadOutcome; onClose: () => void }) {
  const result = outcomes[outcome.status]
  return <ActionResultDialog onClose={onClose} result={{
    status: outcome.status,
    title: outcome.status === 'pending' ? outcome.feedback?.status_label || result.title : result.title,
    detail: outcome.feedback?.reason || result.message,
    nextStep: outcome.feedback?.next_action,
  }} />
}
