import { apiRequest } from './apiClient'

export interface AssignedStudent {
  id: string
  student_id: string | null
  name: string
  program: string | null
}

export interface CoordinatorAssignmentGroup {
  id: string
  name: string
  program: string | null
  can_assign: boolean
  students: AssignedStudent[]
}

export interface CoordinatorAssignments {
  academic_year: string
  semester: '1' | '2'
  coordinators: CoordinatorAssignmentGroup[]
  unassigned_students: AssignedStudent[]
  program_review: ProgramReviewStudent[]
}

export interface ProgramReviewStudent extends AssignedStudent {
  previous_coordinator_id: string
  previous_coordinator_name: string
}

export function getCoordinatorAssignments(): Promise<CoordinatorAssignments> {
  return apiRequest<CoordinatorAssignments>('/api/v1/users/coordinator-assignments')
}

export function assignStudentToCoordinator(
  coordinatorId: string,
  studentId: string,
  academicYear: string,
  semester: '1' | '2',
  confirmedProgram?: string,
  previousCoordinatorId?: string,
): Promise<{ coordinator_id: string; student_id: string }> {
  return apiRequest('/api/v1/users/coordinator-assignments', {
    method: 'POST',
    body: JSON.stringify({ coordinator_id: coordinatorId, student_id: studentId, academic_year: academicYear, semester,
      confirmed_program: confirmedProgram, previous_coordinator_id: previousCoordinatorId }),
  })
}

export function removeStudentCoordinatorAssignment(
  coordinatorId: string,
  studentId: string,
  academicYear: string,
  semester: '1' | '2',
): Promise<{ message: string }> {
  return apiRequest(
    `/api/v1/users/coordinator-assignments/${encodeURIComponent(coordinatorId)}/${encodeURIComponent(studentId)}?academic_year=${encodeURIComponent(academicYear)}&semester=${semester}`,
    { method: 'DELETE' },
  )
}
