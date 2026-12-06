import type { InternshipStartSchedule } from "../components/InternshipStartPanel"
import type { AcceptanceLetterState } from './acceptanceLetterService'
import type { PlacementLetterState } from '../pages/coordinator/PlacementLetter'
import type { AttendanceReviewFields } from '../components/AttendanceEvidence'

import { getDashboardAnalytics } from './analyticsService'
import { apiRequest, apiRequestBlob } from './apiClient'
import type { DashboardData } from '../types/dashboard'

// ============================================================
// COORDINATOR STUDENT TYPES
// ============================================================

export interface CoordinatorStudent {
  id: string
  student_id: string | null
  first_name: string
  last_name: string
  email: string
  phone: string | null
  is_active: boolean
  documents_verified: number
  documents_required: number
  documents_progress_percent: number
  application_count: number
  application_statuses: Record<string, number>
  journey: CoordinatorJourney
}

export interface CoordinatorJourney {
  required_hours: number | null
  approved_hours: number
  remaining_hours: number | null
  progress_percent: number | null
  remaining_percent: number | null
  average_approved_hours_per_day: number | null
  estimated_days_left: number | null
  approved_dtr_count: number
  pending_dtr_count: number
  rejected_dtr_count: number
}

export interface CoordinatorStudentDetail {
  completion_deployment_id?: string | null
  academic_year: string
  semester: '1' | '2'
  student: Pick<
    CoordinatorStudent,
    | 'id'
    | 'student_id'
    | 'first_name'
    | 'last_name'
    | 'email'
    | 'phone'
    | 'is_active'
  >

  journey: CoordinatorJourney

  document_statuses: Array<{
    document_id?: string | null
    application_id?: string
    label?: string
    company_name?: string | null
    preview_path?: string | null
    version_label?: string
    type: string
    status: string
  }>

  documents: Array<{
    version_status?: string
    version_label?: string
    is_current_approved?: boolean
    id: string
    type: string
    filename: string | null
    status: string
    created_at: string
  }>

  applications: Array<{
    id: string
    position: string
    company: string | null
    status: string
    applied_date: string
  }>

  dtr_records: Array<AttendanceReviewFields & {
    id: string
    date: string
    time_in: string
    time_out: string | null
    total_hours: number | null
    status: string
    tasks_completed: string | null
    notes: string | null
    image_in_available: boolean
    image_out_available: boolean
  }>

  journal_entries_per_week: number
  journals: Array<{
    id: string
    week: number
    title: string
    status: string
    summary: string | null
  }>
}

export interface StudentPage {
  items: CoordinatorStudent[]
  total: number
  page: number
  limit: number
  total_pages: number
}

// ============================================================
// HISTORICAL COORDINATOR ASSIGNMENTS
// ============================================================

export interface HistoricalCoordinatorStudent {
  assignment_id: string
  student_id: string
  student_number: string | null
  first_name: string
  last_name: string
  email: string
  academic_year: string
  semester: string
  read_only: boolean
}

export interface HistoricalCoordinatorStudentsResponse {
  items: HistoricalCoordinatorStudent[]
}

export function getCoordinatorHistoricalStudents():
  Promise<HistoricalCoordinatorStudentsResponse> {
  return apiRequest<HistoricalCoordinatorStudentsResponse>(
    '/api/v1/coordinator/historical-students',
  )
}

// ============================================================
// COORDINATOR DASHBOARD
// ============================================================

export function getCoordinatorDashboard(): Promise<DashboardData> {
  return getDashboardAnalytics()
}

// ============================================================
// CURRENT-SEMESTER STUDENTS
// ============================================================

export function getCoordinatorStudents(
  page: number,
  search: string,
): Promise<StudentPage> {
  const params = new URLSearchParams({
    page: String(page),
    limit: '100',
  })

  if (search.trim()) {
    params.set('search', search.trim())
  }

  return apiRequest<StudentPage>(
    `/api/v1/coordinator/students?${params.toString()}`,
  )
}

export function approveJournalWeek(studentId: string, week: number, journalIds: string[]) {
  return apiRequest<{ approved: number }>(`/api/v1/coordinator/journal-review/${encodeURIComponent(studentId)}/weeks/${week}`, {
    method: 'PUT', body: JSON.stringify({ journal_ids: journalIds }),
  })
}

export function getCoordinatorStudentDetail(
  studentId: string,
  signal?: AbortSignal,
): Promise<CoordinatorStudentDetail> {
  return apiRequest<CoordinatorStudentDetail>(
    `/api/v1/coordinator/students/${encodeURIComponent(studentId)}`,
    { signal },
  )
}

export async function getCoordinatorStudentFile(
  studentId: string,
  filePath: string,
  signal?: AbortSignal,
): Promise<{
  url: string
  contentType: string
}> {
  const blob = await apiRequestBlob(
    `/api/v1/coordinator/students/${encodeURIComponent(studentId)}/${filePath}`,
    { signal },
  )

  return {
    url: URL.createObjectURL(blob),
    contentType: blob.type,
  }
}

// ============================================================
// COORDINATOR REVIEW QUEUE TYPES
// ============================================================

export interface CoordinatorReviewApplication {
  start_schedule?: InternshipStartSchedule | null
  acceptance_letter?: AcceptanceLetterState | null
  endorsement: PlacementLetterState & { status: string; document_id: string | null; message: string }
  id: string
  student_id: string
  student_name: string
  company_id?: string
  company_name: string | null
  position: string
  status: string
  applied_date: string
}

export interface CoordinatorReviewDtr extends AttendanceReviewFields {
  id: string
  student_id: string
  student_name: string
  date: string
  time_in: string
  time_out: string | null
  total_hours: number | null
  status: string
  tasks_completed: string | null
  image_in_available: boolean
  image_out_available: boolean
}

export interface CoordinatorReviewJournal {
  id: string
  student_id: string
  student_name: string
  week: number
  title: string
  summary: string | null
  status: string
}

export interface CoordinatorReviewQueue {
  applications: CoordinatorReviewApplication[]
  dtrs: CoordinatorReviewDtr[]
  journals: CoordinatorReviewJournal[]
}

export type ApplicationReviewStatus =
  | 'reviewing'
  | 'endorsed'
  | 'rejected'

export type RecordReviewStatus =
  | 'approved'
  | 'rejected'

// ============================================================
// COORDINATOR REVIEW QUEUE REQUESTS
// ============================================================

export function getCoordinatorReviewQueue(applicationId?: string, dtrId?: string):
  Promise<CoordinatorReviewQueue> {
  const params = new URLSearchParams({ limit: '200' })
  if (applicationId) params.set('application_id', applicationId)
  if (dtrId) params.set('dtr_id', dtrId)
  return apiRequest<CoordinatorReviewQueue>('/api/v1/coordinator/review-queue?' + params)
}

export function reviewCoordinatorApplication(
  id: string,
  status: ApplicationReviewStatus,
): Promise<{
  id: string
  status: string
}> {
  return apiRequest(
    `/api/v1/coordinator/review-queue/applications/${encodeURIComponent(id)}`,
    {
      method: 'PUT',
      body: JSON.stringify({ status }),
    },
  )
}

export function reviewCoordinatorDtr(
  id: string,
  status: RecordReviewStatus,
  overtimeDecision?: 'approved' | 'declined',
  revision?: number,
): Promise<{
  id: string
  status: string
}> {
  return apiRequest(
    `/api/v1/coordinator/review-queue/dtrs/${encodeURIComponent(id)}`,
    {
      method: 'PUT',
      body: JSON.stringify({ status, overtime_decision: overtimeDecision, attendance_revision: revision }),
    },
  )
}

export function reviewCoordinatorJournal(
  id: string,
  status: RecordReviewStatus,
): Promise<{
  id: string
  status: string
}> {
  return apiRequest(
    `/api/v1/coordinator/review-queue/journals/${encodeURIComponent(id)}`,
    {
      method: 'PUT',
      body: JSON.stringify({ status }),
    },
  )
}

export async function getCoordinatorJournalFile(
  studentId: string,
  journalId: string,
): Promise<{
  url: string
  contentType: string
}> {
  const blob = await apiRequestBlob(
    `/api/v1/coordinator/students/${encodeURIComponent(studentId)}/journals/${encodeURIComponent(journalId)}/file`,
  )

  return {
    url: URL.createObjectURL(blob),
    contentType: blob.type,
  }
}

// ============================================================
// COORDINATOR ONBOARDING DOCUMENT VERIFICATION
// ============================================================
//
// Existing Orientation Certificate and COR functionality.
// Preserved for compatibility with the Administrator Portal.
// ============================================================

export interface OnboardingSubmission {
  id: string
  document_kind: string
  original_filename: string
  review_status: string

  validation_result: {
    automatic_result?: string
    reasons?: string[]
    ocr_warning?: string
    details?: Record<string, unknown>
    [key: string]: unknown
  } | null

  review_notes: string | null
  submitted_at: string | null
  reviewed_at: string | null
}

export interface CoordinatorOnboardingQueueItem {
  student: {
    id: string
    student_id: string | null
    name: string
  }

  onboarding: {
    student_id: string
    eligible: boolean
    next_step: string

    orientation: OnboardingSubmission | null
    cor: OnboardingSubmission | null

    coordinator_assignment: {
      status: string
      coordinator_id?: string
      coordinator_name?: string
    }
  }
}

// ============================================================
// GET PENDING ONBOARDING VERIFICATION QUEUE
// ============================================================

export function getCoordinatorOnboardingQueue():
  Promise<CoordinatorOnboardingQueueItem[]> {
  return apiRequest<CoordinatorOnboardingQueueItem[]>(
    '/api/v1/onboarding/verification-queue',
  )
}

// ============================================================
// PREVIEW STUDENT ONBOARDING DOCUMENT
// ============================================================

export async function getCoordinatorOnboardingFile(
  submissionId: string,
): Promise<{
  url: string
  contentType: string
}> {
  const blob = await apiRequestBlob(
    `/api/v1/onboarding/submissions/${encodeURIComponent(submissionId)}/file`,
  )

  return {
    url: URL.createObjectURL(blob),
    contentType: blob.type,
  }
}

// ============================================================
// APPROVE OR REJECT ONBOARDING DOCUMENT
// ============================================================

export function reviewCoordinatorOnboardingSubmission(
  submissionId: string,
  decision: 'verified' | 'rejected',
  notes: string,
): Promise<CoordinatorOnboardingQueueItem['onboarding']> {
  return apiRequest<CoordinatorOnboardingQueueItem['onboarding']>(
    `/api/v1/onboarding/submissions/${encodeURIComponent(submissionId)}/review`,
    {
      method: 'PUT',
      body: JSON.stringify({
        decision,
        notes: notes.trim() || null,
      }),
    },
  )
}

// ============================================================
// COORDINATOR INTERNSHIP DOCUMENT REVIEW
// ============================================================
//
// New functionality:
// - List pending internship documents
// - List all current-semester internship documents
// - Securely preview uploaded documents
// - Approve documents
// - Reject documents with a required reason
//
// These endpoints enforce coordinator/student assignment
// authorization on the backend.
// ============================================================

// ============================================================
// INTERNSHIP DOCUMENT TYPES
// ============================================================

export type InternshipDocumentStatus =
  | 'pending'
  | 'verified'
  | 'rejected'

export type InternshipDocumentDecision =
  | 'verified'
  | 'rejected'

export interface CoordinatorInternshipDocumentStudent {
  id: string
  name: string
  student_id: string | null
}

export interface CoordinatorInternshipDocument {
  version_status?: string
  version_label?: string
  is_current_approved?: boolean
  id: string

  student: CoordinatorInternshipDocumentStudent

  type: string

  description: string | null

  original_filename: string | null

  verification_status: InternshipDocumentStatus

  validation_confidence: number | null

  validation_message: string | null
  supporting_wording?: string | null

  academic_year: string | null

  semester: string | null

  review_notes: string | null

  reviewed_by: string | null

  reviewed_at: string | null

  created_at: string | null
}

export interface InternshipDocumentReviewResult {
  id: string

  verification_status: InternshipDocumentStatus

  review_notes: string | null

  reviewed_by: string | null

  reviewed_at: string | null

  message: string
}

export interface InternshipDocumentFile {
  url: string
  contentType: string
}

// ============================================================
// GET PENDING INTERNSHIP DOCUMENTS
// ============================================================

export function getCoordinatorPendingInternshipDocuments():
  Promise<CoordinatorInternshipDocument[]> {
  return apiRequest<CoordinatorInternshipDocument[]>(
    '/api/v1/documents/coordinator/pending',
  )
}

// ============================================================
// GET ALL CURRENT-SEMESTER INTERNSHIP DOCUMENTS
// ============================================================

export function getCoordinatorAllInternshipDocuments():
  Promise<CoordinatorInternshipDocument[]> {
  return apiRequest<CoordinatorInternshipDocument[]>(
    '/api/v1/documents/coordinator/all',
  )
}

// ============================================================
// PREVIEW INTERNSHIP DOCUMENT
// ============================================================

export async function getCoordinatorInternshipDocumentFile(
  documentId: string,
  signal?: AbortSignal,
): Promise<InternshipDocumentFile> {
  const encodedDocumentId = encodeURIComponent(documentId)

  const blob = await apiRequestBlob(
    `/api/v1/documents/${encodedDocumentId}/image`,
    { signal },
  )

  return {
    url: URL.createObjectURL(blob),
    contentType: blob.type,
  }
}

// ============================================================
// APPROVE OR REJECT INTERNSHIP DOCUMENT
// ============================================================

export function reviewCoordinatorInternshipDocument(
  documentId: string,
  decision: InternshipDocumentDecision,
  notes: string,
): Promise<InternshipDocumentReviewResult> {
  const cleanNotes = notes.trim()

  if (decision === 'rejected' && !cleanNotes) {
    return Promise.reject(
      new Error('A rejection reason is required.'),
    )
  }

  if (cleanNotes.length > 2000) {
    return Promise.reject(
      new Error(
        'Review notes must not exceed 2000 characters.',
      ),
    )
  }

  return apiRequest<InternshipDocumentReviewResult>(
    `/api/v1/documents/${encodeURIComponent(documentId)}/review`,
    {
      method: 'PUT',

      body: JSON.stringify({
        decision,
        notes: cleanNotes || null,
      }),
    },
  )
}

export function revokeCoordinatorInternshipDocument(documentId: string, reason: string): Promise<unknown> {
  return apiRequest(`/api/v1/documents/${encodeURIComponent(documentId)}/revoke`, { method: 'POST', body: JSON.stringify({ reason: reason.trim() }) })
}
