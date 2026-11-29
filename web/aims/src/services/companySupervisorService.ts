import { apiRequest } from './apiClient'

export type SupervisorDraft = { first_name: string; last_name: string; email: string }
export type ExistingSupervisor = { id: string; name: string; email: string }
export type SupervisorResult =
  | { status: 'invited'; email_sent: boolean }
  | { status: 'confirm_existing'; supervisor: ExistingSupervisor }
  | { status: 'already_linked' | 'already_pending' | 'linked' | 'cancelled' | 'removed' }

export type SupervisorAccess = {
  supervisors: { id: string; name: string; email: string; status: 'active' | 'inactive' }[]
  invitations: { id: string; name: string; email: string; status: 'pending' | 'expired'; expires_at: string }[]
  history: { id: string; action: string; email: string; actor: string; at: string }[]
}

const base = (companyId: string) => '/api/v1/companies/' + encodeURIComponent(companyId) + '/supervisors'
export function getSupervisorAccess(companyId: string, signal?: AbortSignal) {
  return apiRequest<SupervisorAccess>(base(companyId), { signal })
}

export function inviteCompanySupervisor(companyId: string, draft: SupervisorDraft, existingId?: string) {
  return apiRequest<SupervisorResult>(base(companyId) + '/invitations', {
    method: 'POST', body: JSON.stringify({ ...draft, existing_supervisor_id: existingId }),
  })
}

export function changeSupervisorAccess(companyId: string, id: string, action: 'resend' | 'cancel' | 'remove') {
  const resource = action === 'remove' ? 'links/' : 'invitations/'
  const path = base(companyId) + '/' + resource + encodeURIComponent(id)
  return apiRequest<SupervisorResult>(action === 'resend' ? path + '/resend' : path, {
    method: action === 'resend' ? 'POST' : 'DELETE',
  })
}
