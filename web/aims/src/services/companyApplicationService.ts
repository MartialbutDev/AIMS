import type { InternshipStartSchedule } from '../components/InternshipStartPanel'
import type { AcceptanceLetterState } from './acceptanceLetterService'
import { apiRequest, apiRequestBlob } from './apiClient'
export interface CompanyApplication { id:string; company_id:string; coordinator_id?:string|null; coordinator_name?:string|null; faculty_letter_id?:string|null; feedback?:string|null; deployment_status?:string|null; deployment_date?:string|null; student_name:string|null; student_email?:string|null; company_name:string|null; position:string; cover_letter:string|null; status:'endorsed'|'interview'|'accepted'|'rejected'; applied_date:string; start_schedule?:InternshipStartSchedule|null; acceptance_letter?:AcceptanceLetterState|null; signed_placement_letter_available?:boolean; resume_id:string|null; application_letter_id:string|null; resume?:{original_filename:string|null}|null; application_letter?:{original_filename:string|null}|null }
export interface CompanyApplicationPage {items:CompanyApplication[];total:number;total_pages:number}
export type ApplicantDeskView = 'applicants' | 'progress'
export const listCompanyApplications=(page:number,view:ApplicantDeskView,focus?:string|null)=>apiRequest<CompanyApplicationPage>('/api/v1/applications/hte?' + new URLSearchParams({ page:String(page), view, limit:'20', ...(focus && page === 1 ? { focus_application: focus } : {}) }))
export const listEligibleCompanyApplicants=(companyId:string,coordinatorId:string,view:ApplicantDeskView)=>apiRequest<CompanyApplicationPage>(
  '/api/v1/applications/hte?' + new URLSearchParams({ company_id:companyId, coordinator_id:coordinatorId, view, acceptance_eligible:'true', limit:'100' })
)
export const decideCompanyApplication=(id:string,status:CompanyApplication['status'],feedback?:string)=>apiRequest<CompanyApplication>(`/api/v1/applications/${encodeURIComponent(id)}`,{method:'PUT',body:JSON.stringify({status,feedback})})
export interface CompanyPredeployment {
  deployment_id: string
  status: string
  deployment_date: string | null
  ready: boolean
  documents: { id: string; label: string }[]
}

const predeploymentPath = (id: string) => '/api/v1/applications/' + encodeURIComponent(id) + '/company-pre-deployment'
export const getCompanyPredeployment = (id: string, signal: AbortSignal) => apiRequest<CompanyPredeployment>(predeploymentPath(id), { signal })
export const getApprovedPredeploymentDocument = (id: string, documentId: string) =>
  apiRequestBlob(predeploymentPath(id) + '/files/' + encodeURIComponent(documentId))

export function saveInternshipStartSchedule(id: string, start_date: string, reporting_instructions: string) {
  return apiRequest<InternshipStartSchedule>(`/api/v1/applications/${encodeURIComponent(id)}/start-schedule`, {
    method: 'PUT', body: JSON.stringify({ start_date, reporting_instructions }),
  })
}
export const getCompanyAttachment=(id:string,kind:'resume'|'application_letter'|'placement_letter')=>apiRequestBlob(`/api/v1/applications/${encodeURIComponent(id)}/attachments/${kind}`)
