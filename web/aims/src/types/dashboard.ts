import type { ApplicationActivity, CompanyApplicationActivity } from './applicationActivity'
import type { InternshipProgress } from './internshipProgress'

export interface DashboardMetric {
  label: string
  value: string
  change: string
  icon: 'users' | 'briefcase' | 'file' | 'chart'
  tone: 'blue' | 'violet' | 'amber' | 'green'
}

export interface DashboardActivity {
  title: string
  detail: string
  time: string
  initials: string
  tone: 'blue' | 'violet' | 'amber' | 'green'
}

export interface CompletionCounts {
  pre_deployment: number; deployed: number; requested: number; company_confirmed: number; returned: number; completed: number; completed_legacy: number
}

export interface DashboardData {
  company_application_activity?: CompanyApplicationActivity
  application_activity?: ApplicationActivity
  progress?: InternshipProgress
  academic_year?: string
  semester?: string
  has_active_designation?: boolean
  completion?: CompletionCounts
  greeting: string
  subtitle: string
  metrics: DashboardMetric[]
  activities: DashboardActivity[]
  tasksTitle: string
  tasks: string[]
  chartTitle: string
  chartCaption: string
  chartValues: number[]
  chartLabels: string[]
}

export type AdminUserRole =
  | 'student'
  | 'coordinator'
  | 'department_head'
  | 'dean'
  | 'career_center'
  | 'company'
  | 'admin'

export interface AdminUser {
  middleName?: string | null
  phone?: string | null
  id: string
  firstName: string
  lastName: string
  email: string
  role: AdminUserRole
  isDepartmentHead?: boolean
  departmentProgram?: string | null
  isSigningDean?: boolean
  isActive: boolean
}

export interface CreateAdminUserInput {
  firstName: string
  lastName: string
  email: string
  password: string
  role: Exclude<AdminUserRole, 'student'> | 'coordinator_department_head'
  departmentProgram?: string
}

export type UserNotificationType =
  | 'application'
  | 'dtr'
  | 'journal'
  | 'document'
  | 'announcement'
  | 'system'

export interface UserNotification {
  id: string
  type: UserNotificationType
  title: string
  message: string
  data?: Record<string, unknown> | null
  isRead: boolean
  createdAt: string
}
