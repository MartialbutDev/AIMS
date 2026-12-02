const REMINDER_ROUTES = [
  '/(student)/completion',
  '/(student)/applications/direct-placements',
  '/(student)/applications/new',
  '/(student)/documents',
  '/(student)/documents/templates',
  '/(student)/applications',
  '/(student)/pre-deployment',
  '/onboarding',
  '/(student)/notifications',
  '/(student)/dtr',
  '/(student)/journals',
] as const;

function notificationData(value: unknown): Record<string, unknown> | null {
  let payload = value;
  if (typeof payload === 'string') {
    try { payload = JSON.parse(payload); } catch { return null; }
  }
  if (!payload || typeof payload !== 'object') return null;
  return payload as Record<string, unknown>;
}

export function getStudentReminderRoute(value: unknown): typeof REMINDER_ROUTES[number] | null {
  const record = notificationData(value);
  return REMINDER_ROUTES.find(route => route === record?.route) ?? null;
}

export function getStudentNotificationTarget(value: unknown) {
  const data = notificationData(value);
  if (data?.source === 'direct_placement' && typeof data.placement_id === 'string') {
    return { pathname: '/(student)/applications/direct-placements' as const, params: { placement: data.placement_id } };
  }
  if ((data?.source === 'acceptance_letter' || data?.source === 'company_moa') && typeof data.application_id === 'string') {
    return { pathname: '/(student)/applications/[id]' as const, params: { id: data.application_id } };
  }
  if (data?.source === 'company_request' && typeof data.request_id === 'string') {
    return { pathname: '/(student)/applications/new' as const, params: { requestId: data.request_id } };
  }
  if (data?.source === 'attendance_absence' && typeof data.absence_id === 'string') {
    return { pathname: '/(student)/dtr' as const, params: { absenceId: data.absence_id } };
  }
  if (data?.source === 'scheduled_internship_reminder' && data.reminder_kind === 'previous_attendance_open' && typeof data.dtr_id === 'string') {
    return { pathname: '/(student)/dtr/[id]' as const, params: { id: data.dtr_id } };
  }
  return null;
}
