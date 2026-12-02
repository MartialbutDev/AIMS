import { useFocusEffect } from 'expo-router'
import { useCallback, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import { useTheme } from '../context/ThemeContext'
import api from '../services/api'
import { notificationService } from '../services/notification.service'

type Partner = { id: string; name: string }
const statuses = {
  under_review: 'Under review',
  awaiting_moa: 'Awaiting MOA',
  awaiting_intake: 'Awaiting intake',
  available: 'Available to apply',
  declined: 'Declined',
}
type RequestRecord = {
  id: string; company_name: string; status: keyof typeof statuses
  company: Partner | null; review_note: string | null
}
type RequestPage = { items: RequestRecord[]; total: number }
type SubmitResult = { existing_company: Partner | null; duplicate: boolean }
const base = '/company-requests'
const empty = { company_name: '', address: '', contact_person: '', contact_email: '', contact_phone: '', reason: '' }
const fields = [
  { name: 'company_name', label: 'Company name', max: 255 },
  { name: 'address', label: 'Company address', max: 500 },
  { name: 'contact_person', label: 'Contact person', max: 100 },
  { name: 'contact_email', label: 'Contact email', max: 255, keyboard: 'email-address' },
  { name: 'contact_phone', label: 'Contact phone', max: 40, keyboard: 'phone-pad' },
  { name: 'reason', label: 'Why are you requesting this company?', max: 500, multiline: true },
] as const

function errorMessage(error: unknown, fallback: string) {
  const detail = (error as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail
  return typeof detail === 'string' ? detail : fallback
}

export function StudentCompanyRequests({ onApply, initiallyOpen = false, requestId }: {
  onApply: (id: string) => Promise<void>
  initiallyOpen?: boolean
  requestId?: string
}) {
  const { colors, isDark } = useTheme()
  const [open, setOpen] = useState(initiallyOpen)
  const [draft, setDraft] = useState(empty)
  const [data, setData] = useState<RequestPage | null>(null)
  const [page, setPage] = useState(0)
  const [refresh, setRefresh] = useState(0)
  const [loadError, setLoadError] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [existing, setExisting] = useState<Partner | null>(null)
  const guard = useRef(false)
  const mainColor = isDark ? colors.accent : '#0d0d30'
  const mainText = isDark ? '#0d0d30' : '#fff'

  useFocusEffect(useCallback(() => {
    if (!open) return
    const controller = new AbortController()
    api.get<RequestPage>(base, { params: { offset: page * 20, request_id: requestId }, signal: controller.signal })
      .then(({ data: result }) => {
        if (controller.signal.aborted) return
        setData(result); setLoadError('')
        const visible = new Set(result.items.map(item => item.id))
        void notificationService.getActivitySections().then(sections => {
          if (controller.signal.aborted) return
          const viewed = (sections.company_requests?.unread ?? []).filter(alert => alert.record_id && visible.has(alert.record_id))
          return notificationService.markActivityRead(viewed.map(alert => alert.id))
        }).catch(() => { /* Retry when the requests are reopened. */ })
      })
      .catch(cause => {
        if (!controller.signal.aborted) setLoadError(errorMessage(cause, 'Could not load requests. Try refreshing.'))
      })
    return () => controller.abort()
  }, [open, page, refresh, requestId]))

  function reload(nextPage = page) {
    setData(null)
    setLoadError('')
    setPage(nextPage)
    setRefresh(value => value + 1)
  }

  async function submit() {
    if (guard.current) return
    const { company_name, address, reason, contact_person, contact_email, contact_phone } = draft
    setExisting(null)
    setMessage('')
    setError('')
    if (company_name.trim().length < 2 || address.trim().length < 3 || reason.trim().length < 5) {
      setError('Enter the company name, address, and a brief reason.')
      return
    }
    if (!contact_email.trim() && !contact_phone.trim()) {
      setError('Enter a company contact email or phone number.')
      return
    }
    if (contact_email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact_email.trim()) || contact_phone.trim() && contact_phone.trim().length < 5) {
      setError('Check the company contact email or phone number.')
      return
    }
    guard.current = true
    setBusy(true)
    try {
      const { data: result } = await api.post<SubmitResult>(base, {
        company_name: company_name.trim(), address: address.trim(), reason: reason.trim(),
        contact_person: contact_person.trim() || null, contact_email: contact_email.trim() || null, contact_phone: contact_phone.trim() || null,
      })
      setDraft(empty)
      setExisting(result.existing_company)
      setMessage(result.existing_company ? 'This company is already available in AIMS.' :
        result.duplicate ? 'You already have a request for this company.' : 'Request sent to Career Center.')
      reload(0)
    } catch (cause) { setError(errorMessage(cause, 'Could not confirm your request. Try again to check.')) }
    finally { guard.current = false; setBusy(false) }
  }

  async function apply(partner: Partner) {
    if (guard.current) return
    guard.current = true
    setBusy(true)
    setError('')
    try { await onApply(partner.id) }
    catch (cause) { setError(errorMessage(cause, 'Could not open the company. Try again.')) }
    finally { guard.current = false; setBusy(false) }
  }

  function button(label: string, run: () => void, primary = false, disabled = busy) {
    return <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={run}
      style={[styles.button, { borderColor: primary ? mainColor : colors.border, backgroundColor: primary ? mainColor : colors.card, opacity: disabled ? 0.65 : 1 }]}>
      <Text style={[styles.label, { color: primary ? mainText : colors.textPrimary }]}>{label}</Text>
    </Pressable>
  }

  return <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} style={styles.trigger} onPress={() => setOpen(value => !value)}>
      <Text style={[styles.title, { color: colors.textPrimary }]}>Request a company</Text>
      <Text style={[styles.label, { color: colors.textSecondary }]}>{open ? 'Hide' : 'Open'}</Text>
    </Pressable>
    {open && <View style={styles.body}>
      <Text style={{ color: colors.textSecondary }}>Suggest an internship company you can’t find in AIMS. Provide an email or phone number.</Text>
      {fields.map(field => <View key={field.name} style={styles.field}>
        <Text style={[styles.label, { color: colors.textPrimary }]}>{field.label}</Text>
        <TextInput accessibilityLabel={field.label} value={draft[field.name]} maxLength={field.max} editable={!busy}
          autoCapitalize={field.name === 'contact_email' ? 'none' : 'sentences'}
          keyboardType={'keyboard' in field ? field.keyboard : 'default'} multiline={'multiline' in field}
          onChangeText={value => setDraft(previous => ({ ...previous, [field.name]: value }))}
          style={[styles.input, { color: colors.textPrimary, borderColor: colors.border }, 'multiline' in field && styles.multiline]} />
      </View>)}
      {button(busy ? 'Please wait…' : 'Send request', () => void submit(), true)}
      {!!message && <Text accessibilityLiveRegion="polite" style={{ color: colors.textPrimary }}>{message}</Text>}
      {existing && button('View & apply', () => void apply(existing))}
      {!!error && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ color: colors.textPrimary }}>{error}</Text>}
      <View style={styles.heading}>
        <Text style={[styles.title, { color: colors.textPrimary }]}>Your requests</Text>
        {button('Refresh', () => reload())}
      </View>
      {loadError ? <Text accessibilityRole="alert" style={{ color: colors.textPrimary }}>{loadError}</Text> :
        !data ? <ActivityIndicator accessibilityLabel="Loading company requests" color={colors.accent} /> :
        !data.items.length ? <Text style={{ color: colors.textSecondary }}>No company requests on this page.</Text> :
        data.items.map(record => <View key={record.id} style={[styles.record, { borderColor: colors.border }]}>
          <Text style={[styles.label, { color: colors.textPrimary }]}>{record.company_name}</Text>
          <Text style={{ color: colors.textSecondary }}>{statuses[record.status]}</Text>
          {record.review_note && <Text style={{ color: colors.textPrimary }}>{record.review_note}</Text>}
          {record.status === 'awaiting_intake' &&
            <Text style={{ color: colors.textSecondary }}>Applications open when the company has available slots and is accepting interns.</Text>}
          {record.status === 'available' && record.company && button('View & apply', () => void apply(record.company!))}
        </View>)}
      {!requestId && (page > 0 || !!data && data.total > 20) && <View style={styles.heading}>
        {button('Previous', () => reload(page - 1), false, page === 0 || busy)}
        <Text style={{ color: colors.textSecondary }}>Page {page + 1}</Text>
        {button('Next', () => reload(page + 1), false, !data || (page + 1) * 20 >= data.total || busy)}
      </View>}
    </View>}
  </View>
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 14, marginBottom: 16 },
  trigger: { paddingHorizontal: 16, paddingVertical: 12, minHeight: 48, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 },
  body: { paddingHorizontal: 16, paddingBottom: 16, gap: 12 },
  title: { fontSize: 17, fontWeight: '700', flexShrink: 1 },
  label: { fontSize: 15, fontWeight: '600' },
  field: { gap: 5 },
  input: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 9, minHeight: 48, fontSize: 16 },
  multiline: { minHeight: 82, textAlignVertical: 'top' },
  heading: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  record: { borderWidth: 1, borderRadius: 8, padding: 12, gap: 7 },
  button: { minHeight: 48, borderWidth: 1, borderRadius: 8, paddingHorizontal: 14, paddingVertical: 10, alignItems: 'center', justifyContent: 'center', alignSelf: 'flex-start' },
})
