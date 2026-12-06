export function notificationDestination(data: Record<string, unknown> | null | undefined, kind: string, root: string, title?: string): string | null {
  const allowed: Record<string, string[]> = {
    student: ['onboarding', 'applications', 'documents', 'forms', 'pre-deployment', 'attendance', 'journals', 'completion', 'direct-placements'],
    coordinator: ['notifications', 'applications', 'students', 'document-verification', 'document-templates', 'direct-placements'],
    dean: ['notifications', 'direct-placements'], 'career-center': ['notifications', 'applications', 'companies', 'direct-placements'],
    company: ['notifications', 'applications', 'interns'], admin: ['notifications', 'document-verification', 'coordinators'],
  }
  if (data?.source === 'completion' && root === 'student' && data.action === 'company_confirmed' && typeof data.application_id === 'string') {
    return '/student/applications?' + new URLSearchParams({ id: data.application_id })
  }
  if (data?.source === 'completion' && root === 'company' && data.action === 'acknowledged' && typeof data.deployment_id === 'string') {
    return '/company/interns?' + new URLSearchParams({ deployment: data.deployment_id })
  }
  if (data?.source === 'completion' && root === 'admin') return null
  if (data?.source === 'completion' && ['student','coordinator','company','dean','career-center'].includes(root)) {
    return `/${root}/completion` + (typeof data.deployment_id === 'string' ? '?' + new URLSearchParams({ deployment: data.deployment_id }) : '')
  }
  if (data?.source === 'overdue_document_summary' && root === 'coordinator') {
    const query = new URLSearchParams({ deadlines: 'overdue' })
    if (typeof data.document_type === 'string') query.set('document', data.document_type)
    return '/coordinator/document-verification?' + query + '#document-submission-deadlines'
  }
  const acceptanceNotice = data?.source === 'acceptance_letter' || (data?.source === 'application' && [
    'Acceptance Letter ready for review', 'Company Acceptance Letter uploaded', 'Acceptance Letter verified',
    'Acceptance Letter needs attention', 'Acceptance Letter needs replacement',
  ].includes(title ?? ''))
  if (acceptanceNotice && typeof data?.application_id === 'string') {
    if (root === 'student') return '/student/applications?' + new URLSearchParams({ id: data.application_id })
    if (root === 'company') return '/company/applications?' + new URLSearchParams({ application: data.application_id, view: 'progress' })
    if (root === 'coordinator') return '/coordinator/applications?' + new URLSearchParams({ view: 'reviews', application: data.application_id })
  }
  if (data?.source === 'attendance_absence' && typeof data.absence_id === 'string') {
    if (root === 'student') return '/student/attendance?' + new URLSearchParams({ absence: data.absence_id })
    if (root === 'company' && typeof data.deployment_id === 'string') {
      return '/company/interns?' + new URLSearchParams({ deployment: data.deployment_id, absence: data.absence_id })
    }
  }
  if ((data?.source === 'deployment_review' || data?.source === 'deployment') && typeof data.deployment_id === 'string') {
    if (root === 'coordinator' && typeof data.student_id === 'string') {
      return '/coordinator/students?' + new URLSearchParams({ student: data.student_id, deployment: data.deployment_id }) + '#deployment-approval-heading'
    }
    if (root === 'company' && typeof data.application_id === 'string') {
      return '/company/applications?' + new URLSearchParams({ application: data.application_id, view: 'progress' })
    }
  }
  if (data?.source === 'company_moa' && typeof data.company_id === 'string') {
    if (root === 'career-center') return '/career-center/companies?' + new URLSearchParams({ partner: data.company_id })
    if (root === 'coordinator') return '/coordinator/applications?' + new URLSearchParams({ company: data.company_id, view: 'applicants' })
    if (root === 'company') return '/company/applications'
    if (root === 'student' && typeof data.application_id === 'string') {
      return '/student/applications?' + new URLSearchParams({ id: data.application_id })
    }
    if (root === 'student') return '/student/direct-placements'
  }
  if (data?.source === 'faculty_letter' && ['coordinator', 'department-head', 'dean'].includes(root) && typeof data.letter_id === 'string') {
    const signingInbox = data.action === 'signature_requested' || title === 'Letter of Intent ready for your signature'
      || (data.action === 'signature_reminder' && data.signing_role === 'coordinator_department_head')
    if (root === 'coordinator' && !signingInbox && typeof data.company_id === 'string') {
      return '/coordinator/applications?' + new URLSearchParams({ company: data.company_id, view: 'applicants', letter: data.letter_id })
    }
    return '/' + root + '/documents-to-sign?letter=' + encodeURIComponent(data.letter_id)
  }
  if (root === 'company' && (data?.source === 'company_predeployment' || data?.source === 'deployment') && typeof data.application_id === 'string') {
    return '/company/applications?' + new URLSearchParams({ application: data.application_id, view: 'progress' })
  }
  if (root === 'company' && data?.source === 'company_placement_letter' && typeof data.application_id === 'string') {
    return '/company/applications?' + new URLSearchParams({ application: data.application_id })
  }
  if (root === 'student' && (data?.source === 'student_placement_letter' || data?.source === 'company_application_decision') && typeof data.application_id === 'string') {
    return '/student/applications?' + new URLSearchParams({ id: data.application_id })
  }
  if (data?.source === 'company_request') {
    const page = ({ student: 'companies', 'career-center': 'companies', coordinator: 'applications' } as Record<string, string>)[root]
    const query = new URLSearchParams()
    if (root === 'coordinator') query.set('view', 'reviews')
    if (typeof data.request_id === 'string') query.set('request', data.request_id)
    if (page) return '/' + root + '/' + page + (query.size ? '?' + query : '') + '#company-requests'
  }
  if (kind === 'journal' && root === 'coordinator') {
    if (data?.source === 'journal_review_reminder' && typeof data.record_count === 'number' && data.record_count > 1) {
      return '/coordinator/applications?view=reviews&tab=journals'
    }
    const params = new URLSearchParams()
    if (typeof data?.student_id === 'string' && data.student_id) {
      params.set('student', data.student_id)
      params.set('section', 'journals')
      if (typeof data.journal_id === 'string') params.set('journal', data.journal_id)
    }
    return '/coordinator/students' + (params.size ? '?' + params : '')
  }
  if (data?.source === 'dtr_correction') {
    if (root === 'student') return '/student/attendance'
    if (root === 'coordinator' || root === 'company') {
      return `/${root}/dtr-corrections` + (typeof data.correction_id === 'string'
        ? '?' + new URLSearchParams({ correction: data.correction_id }) : '')
    }
  }
  if (kind === 'dtr' && typeof data?.dtr_id === 'string') {
    if (root === 'coordinator' && data.source === 'dtr_review_reminder' && typeof data.record_count === 'number' && data.record_count > 1) {
      return '/coordinator/applications?view=reviews&tab=attendance'
    }
    if (root === 'student') return '/student/attendance?' + new URLSearchParams({ dtr: data.dtr_id })
    if (root === 'coordinator' && (data.source !== 'attendance_event' || data.action === 'clock_out')) {
      return '/coordinator/applications?' + new URLSearchParams({ view: 'reviews', dtr: data.dtr_id })
    }
    if (root === 'coordinator' && typeof data.student_id === 'string') {
      return '/coordinator/students?' + new URLSearchParams({ student: data.student_id })
    }
    if (root === 'company' && typeof data.deployment_id === 'string') {
      const query = new URLSearchParams({ deployment: data.deployment_id })
      if (data.source !== 'dtr_review_reminder' || data.record_count === 1) query.set('dtr', data.dtr_id)
      return '/company/interns?' + query + (data.source === 'dtr_review_reminder' ? '#workplace-attendance' : '')
    }
  }
  if (root === 'student') {
    if (data?.source === 'direct_placement' && typeof data.placement_id === 'string') {
      return '/student/direct-placements?' + new URLSearchParams({ placement: data.placement_id })
    }
    const destination = ({onboarding:'onboarding',document_template:'forms',direct_placement:'direct-placements',deployment:'pre-deployment',predeployment_verified:'pre-deployment'} as Record<string,string>)[String(data?.source || '')]
    if (destination) return `/student/${destination}`
  }
  if (data?.source === 'completion' && data?.web_path === `/${root}/completion`) return `/${root}/completion`
  const path = data?.web_path
  if (root === 'admin' && path === '/admin/assignments') return '/admin/users'
  if (typeof path === 'string' && (allowed[root] ?? []).some(page => path === `/${root}/${page}`)) return path
  if (root === 'student') {
    const destination = kind === 'application' ? 'applications' : kind === 'dtr' ? 'attendance' : kind === 'journal' ? 'journals' : kind === 'document' ? 'documents' : null
    if (destination) return `/student/${destination}`
  }
  if (kind === 'application' && ['coordinator', 'company', 'career-center'].includes(root)) return `/${root}/applications`
  return null
}
