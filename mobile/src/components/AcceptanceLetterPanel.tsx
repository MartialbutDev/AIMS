import { useRef, useState } from 'react'
import { isAxiosError } from 'axios'
import * as DocumentPicker from 'expo-document-picker'
import { Text, TouchableOpacity, View } from 'react-native'
import { useTheme } from '../context/ThemeContext'
import api from '../services/api'
import { openPrivateFile } from '../services/privateFile.service'

export interface AcceptanceLetterState {
  status: 'missing' | 'pending' | 'verified' | 'rejected'
  submission_id: string | null
  group_copy?: boolean
  review_notes: string | null
}

const statusLabels = {
  missing: 'Awaiting acceptance letter', pending: 'Pending review',
  verified: 'Verified', rejected: 'Replacement needed',
}

export function AcceptanceLetterPanel({ id, letter, readOnly, refresh }: {
  id: string; letter: AcceptanceLetterState; readOnly: boolean; refresh: () => void
}) {
  const { colors, isDark } = useTheme()
  const [file, setFile] = useState<DocumentPicker.DocumentPickerAsset | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const guard = useRef(false)
  const path = `/applications/${encodeURIComponent(id)}/acceptance-letter`
  const canUpload = !readOnly && (letter.status === 'missing' || letter.status === 'rejected')
  async function select() {
    setError('')
    try {
      const result = await DocumentPicker.getDocumentAsync({ type: ['application/pdf', 'image/jpeg', 'image/png'], copyToCacheDirectory: true })
      if (!result.canceled) {
        const selected = result.assets[0]
        if (selected.size && selected.size > 10 * 1024 * 1024) {
          setError('Choose a PDF, JPG or PNG no larger than 10 MB.')
          return
        }
        setFile(selected)
      }
    } catch { setError('Could not open the file picker. Try again.') }
  }
  async function upload() {
    if (!file || guard.current) return
    guard.current = true
    setBusy(true)
    setError('')
    try {
      const body = new FormData()
      body.append('file', { uri: file.uri, name: file.name, type: file.mimeType || 'application/octet-stream' } as unknown as Blob)
      await api.post(path, body, { timeout: 120000 })
      setFile(null)
      refresh()
    } catch (failure) {
      const detail = isAxiosError(failure) ? failure.response?.data?.detail : null
      setError(typeof detail === 'string' ? detail : 'Could not confirm the upload. Check your application status before trying again.')
    } finally {
      guard.current = false
      setBusy(false)
    }
  }
  const background = isDark ? colors.accent : '#0B0B2F'
  return <View style={{ marginTop: 12, padding: 14, gap: 8, borderRadius: 12, backgroundColor: colors.surfaceSecondary }}>
    <Text style={{ color: colors.textPrimary, fontSize: 16, fontWeight: '700' }}>Company Acceptance Letter</Text>
    <Text style={{ color: colors.textSecondary }}>{statusLabels[letter.status]}</Text>
    {!!letter.review_notes && <Text style={{ color: colors.textPrimary }}>{letter.review_notes}</Text>}
    {letter.group_copy && <Text style={{ color: colors.textSecondary }}>Ask your coordinator for your individual copy of the Acceptance Letter.</Text>}
    {!!letter.submission_id && !letter.group_copy && <TouchableOpacity accessibilityRole="button" style={{ minHeight: 44, justifyContent: 'center' }} onPress={() => {
      void openPrivateFile(path + '/file', 'document').catch(e => setError(e instanceof Error ? e.message : 'Could not open your letter.'))
    }}><Text style={{ color: colors.textPrimary, fontWeight: '600' }}>View uploaded letter</Text></TouchableOpacity>}
    {canUpload && <>
      <Text style={{ color: colors.textSecondary }}>Company-issued PDF, JPG or PNG, up to 10 MB.</Text>
      {file && <Text style={{ color: colors.textPrimary }}>{file.name}</Text>}
      <TouchableOpacity accessibilityRole="button" disabled={busy} onPress={() => void select()} style={{ minHeight: 44, justifyContent: 'center' }}>
        <Text style={{ color: colors.textPrimary, fontWeight: '600' }}>{file ? 'Change file' : 'Choose file'}</Text>
      </TouchableOpacity>
      <TouchableOpacity accessibilityRole="button" accessibilityState={{ disabled: busy || !file }} disabled={busy || !file} onPress={() => void upload()}
        style={{ minHeight: 44, borderRadius: 8, backgroundColor: background, opacity: busy || !file ? 0.65 : 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 }}>
        <Text style={{ color: isDark ? colors.onAccent : '#FFFFFF', fontWeight: '700' }}>{busy ? 'Uploading…' : letter.status === 'rejected' ? 'Upload replacement' : 'Upload acceptance letter'}</Text>
      </TouchableOpacity>
    </>}
    {!!error && <Text accessibilityRole="alert" style={{ color: colors.textPrimary }}>{error}</Text>}
  </View>
}
