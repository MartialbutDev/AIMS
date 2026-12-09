export const applicationSteps = ['Prepare documents', 'Submit application', 'Upload endorsement', 'Track review', 'Complete pre-deployment', 'Await deployment approval'] as const;
export function applicationStep(stage: string) {
  const states: Record<string, { index: number; message: string; action: string; kind: string }> = {
    prepare: { index: 0, message: 'Select your approved résumé and application letter.', action: 'Continue', kind: 'prepare' },
    submit: { index: 1, message: 'Check your company and attachments before submitting.', action: 'Submit application', kind: 'submit' },
    coordinator_letter: { index: 2, message: 'Your coordinator is preparing the Letter of Intent & Endorsement for this company.', action: 'Refresh status', kind: 'refresh' },
    upload_endorsement: { index: 2, message: 'Upload your school-issued endorsement letter before forwarding.', action: 'Upload endorsement', kind: 'endorsement' },
    endorsement_review: { index: 2, message: 'Your endorsement letter is awaiting approval.', action: 'Refresh status', kind: 'refresh' },
    coordinator_review: { index: 3, message: 'Your coordinator is reviewing your application.', action: 'Refresh status', kind: 'refresh' },
    company_review: { index: 3, message: 'Your application is awaiting the company’s decision.', action: 'Refresh status', kind: 'refresh' },
    upload_acceptance: { index: 3, message: 'Upload the company Acceptance Letter when it is available.', action: 'Upload acceptance letter', kind: 'acceptance' },
    acceptance_review: { index: 3, message: 'Your coordinator is reviewing the company Acceptance Letter.', action: 'Refresh status', kind: 'refresh' },
    replace_acceptance: { index: 3, message: 'Your company acceptance stands. Check the feedback and upload a corrected letter.', action: 'Upload replacement', kind: 'acceptance' },
    pre_deployment: { index: 4, message: 'Complete these requirements before deployment.', action: 'View checklist', kind: 'checklist' },
    deployment_approval: { index: 5, message: 'Your requirements are approved. Await coordinator approval.', action: 'View checklist', kind: 'checklist' },
    start_scheduled: { index: 5, message: 'Deployment approved. Attendance opens on your confirmed start date.', action: 'View start date', kind: 'checklist' },
    deployed: { index: 6, message: 'Deployment approved. You can now record attendance.', action: 'Open attendance', kind: 'attendance' },
    completed: { index: 6, message: 'Your internship is complete.', action: 'View archive', kind: 'completion' },
  };
  return states[stage] || null;
}
export function documentLabel(status: string, version?: string, current = false) {
  if (current) return 'Current approved';
  if (version === 'superseded') return 'Previous version';
  if (version === 'revoked' || status === 'approval_revoked') return 'Approval revoked';
  if (status === 'rejected') return 'Rejected';
  if (version === 'pending_replacement') return 'Pending replacement';
  if (status === 'verified') return 'Approved';
  return 'Pending review';
}
const preDeploymentUploadNames = new Map([
  ['orientation', 'Orientation Certificates'],
  ['waiver', 'Waiver / Consent forms'],
  ['medical_certificate', 'Medical Certificates'],
  ['internship_plan', 'Internship Plans'],
  ['internship_contract', 'Internship Contracts'],
]);

export function preDeploymentUploadWarning(type: string | null | undefined, allowedTypes?: readonly string[] | null) {
  if (!type || !allowedTypes || allowedTypes.includes(type)) return '';
  const name = preDeploymentUploadNames.get(type);
  return name ? `${name} can be uploaded after the company accepts you in AIMS. Choose your résumé or application letter to continue.` : '';
}

export function uploadFileError(file: { name: string; size?: number; type?: string }) {
  if (!/\.(pdf|jpe?g|png)$/i.test(file.name)) return 'Choose a file in one of these formats: PDF, JPG or PNG.';
  if (file.size != null && file.size > 10 * 1024 * 1024) return 'This file exceeds the 10 MB upload limit. Choose a smaller copy.';
  if (file.size === 0) return 'This file is empty. Choose another copy.';
  if (file.type && !['application/pdf', 'image/jpeg', 'image/png', 'application/octet-stream'].includes(file.type)) return 'Choose a file in one of these formats: PDF, JPG or PNG.';
  return '';
}
