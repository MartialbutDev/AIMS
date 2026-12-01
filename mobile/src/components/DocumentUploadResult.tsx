import { ActionResultModal, type ActionResult } from './ActionResultModal';
import { documentFeedback, type StudentDocumentFeedback } from '../utils/documentFeedback';

export interface DocumentUploadResponse {
  status: 'verified' | 'pending' | 'rejected';
  document?: { id: string; version_status?: string };
  student_feedback?: StudentDocumentFeedback;
}

export function DocumentUploadResult({ result, close, openDocument, returnToApplication, returnToDraft }: {
  result: DocumentUploadResponse;
  close: () => void;
  openDocument?: () => void;
  returnToApplication?: () => void;
  returnToDraft?: () => void;
}) {
  const feedback = documentFeedback(result.status, result.student_feedback, result.document?.version_status);
  const title = result.status === 'pending' ? feedback.status_label
    : result.status === 'verified' ? 'Document approved' : 'Document rejected';
  const secondary: ActionResult['secondary'] = [];
  if (openDocument) secondary.push({ label: 'View document', onPress: openDocument });
  if (returnToApplication) secondary.push({ label: 'Return to application steps', onPress: returnToApplication });
  return <ActionResultModal close={close} result={{
    title, status: result.status, detail: feedback.reason, nextStep: feedback.next_action,
    action: returnToDraft ? { label: 'Back to application', onPress: returnToDraft } : undefined,
    secondary,
  }} />;
}
