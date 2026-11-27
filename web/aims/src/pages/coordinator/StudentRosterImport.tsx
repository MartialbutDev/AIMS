import { useState } from 'react'
import { apiRequest } from '../../services/apiClient'

const fields = { student_id: 'Student ID No.', full_name: 'Full name', program: 'Program', semester: 'Semester', email: 'Email' }
type Column = keyof typeof fields
type Row = Record<Column, string>
type Preview = { academic_year: string; semester: string; rows: Row[] }
const columns = Object.keys(fields) as Column[]
const base = '/api/v1/coordinator/student-roster'

export function StudentRosterImport({ onImported }: { onImported: () => void }) {
  const [preview, setPreview] = useState<Preview | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  async function read(file?: File) {
    setPreview(null)
    setMessage('')
    if (!file) return
    setBusy(true)
    try {
      const data = new FormData()
      data.append('file', file)
      setPreview(await apiRequest<Preview>(base + '/preview', { method: 'POST', body: data }))
    } catch (err) { setMessage(err instanceof Error ? err.message : 'Could not read roster.') }
    finally { setBusy(false) }
  }
  async function save() {
    if (!preview || busy) return
    setBusy(true)
    try {
      const result = await apiRequest<{ created: number; skipped: number }>(base + '/confirm', { method: 'POST', body: JSON.stringify(preview) })
      setPreview(null)
      setMessage(`Created ${result.created} accounts. Already on your roster: ${result.skipped}.`)
      onImported()
    } catch (err) { setMessage(err instanceof Error ? err.message : 'Check the roster and retry.') }
    finally { setBusy(false) }
  }
  return <details className="panel" style={{ padding: '1rem' }}>
    <summary><strong>Import students</strong></summary>
    <p>Upload a CSV or PDF with one student per row. Use these columns in order.</p>
    <p>{Object.values(fields).join(' · ')}</p>
    <label>Roster file (up to 100 students, 10 MB) <input type="file" accept=".csv,.pdf" disabled={busy} onChange={e => { void read(e.target.files?.[0]); e.target.value = '' }} /></label>
    {preview && <form onSubmit={e => { e.preventDefault(); void save() }}>
      <p>Review {preview.rows.length} students for AY {preview.academic_year}, semester {preview.semester}. Check names, IDs and email addresses before creating accounts.</p>
      <div style={{ overflowX: 'auto' }}><table><thead><tr>{columns.map(k => <th key={k}>{fields[k]}</th>)}</tr></thead>
        <tbody>{preview.rows.map((row, i) => <tr key={i}>{columns.map(k => <td key={k}><input aria-label={fields[k] + ', row ' + (i + 1)} required disabled={busy} type={k === 'email' ? 'email' : 'text'} value={row[k]} onChange={e => {
          const value = e.target.value
          setPreview({ ...preview, rows: preview.rows.map((item, j) => i === j ? { ...item, [k]: value } : item) })
        }} /></td>)}</tr>)}</tbody></table></div>
      <p>New students sign in with their student ID as their initial password. Ask them to change it after sign-in.</p>
      <button className="primary-button" disabled={busy}>Create student accounts</button>
    </form>}
    <p role="status">{busy ? 'Processing roster…' : message}</p>
  </details>
}
