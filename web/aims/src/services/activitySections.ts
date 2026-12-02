import type { ActivityCategory } from '../components/ActivityIndicators'
import type { UserSession } from '../types/auth'

export const sectionCategories: Record<string, ActivityCategory[]> = {
  students: ['documents','attendance','journals','deployment','assignments'],
  interns: ['attendance','journals','company_access','absences'],
  applications: ['applications','acceptance_letters','company_requests'], 'document-verification': ['documents','onboarding'],
  'direct-placements': ['placements'], completion: ['completion'],
  'dtr-corrections': ['corrections'], 'document-templates': ['forms'],
  'documents-to-sign': ['signing'],
  coordinators: ['coordinators'], assignments: ['assignments'], 'company-access': ['company_access'],
  documents: ['documents'], onboarding: ['onboarding'], attendance: ['attendance','corrections','absences'], journals: ['journals'], forms: ['forms'],
  'pre-deployment': ['deployment'], companies: ['company_access','company_requests'],
}

export function activityCategoriesForSection(section: string, role?: UserSession['role']): ActivityCategory[] {
  if (section === 'applications' && role === 'company') return ['applications', 'acceptance_letters', 'deployment']
  return sectionCategories[section] || []
}
