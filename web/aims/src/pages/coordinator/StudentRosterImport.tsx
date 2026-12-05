import { useRef, useState } from 'react'
import { Icon } from '../../components/Icons'
import { apiRequest } from '../../services/apiClient'
import './student-roster-import.css'

const fields = {
  student_id: 'Student ID No.', full_name: 'Full name', program: 'Program', semester: 'Semester',
  email: 'Email', gender: 'Gender', phone: 'Contact Number',
}
type Column = keyof typeof fields
type Row = Record<Column, string>
type Preview = { academic_year: string; semester: string; rows: Row[] }
const columns = Object.keys(fields) as Column[]
const base = '/api/v1/coordinator/student-roster'

export function StudentRosterImport({ onImported }: { onImported: () => void }) {
  const fileInput = useRef<HTMLInputElement>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [fileName, setFileName] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null)

  async function read(file?: File) {
    if (!file || busy) return
    setPreview(null)
    setMessage(null)
    setFileName(file.name)
    setBusy(true)
    try {
      const data = new FormData()
      data.append('file', file)
      setPreview(await apiRequest<Preview>(base + '/preview', { method: 'POST', body: data }))
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : 'Could not read the roster.', error: true })
    } finally {
      setBusy(false)
    }
  }

  async function save() {
    if (!preview || busy) return
    setBusy(true)
    setMessage(null)
    try {
      const result = await apiRequest<{ created: number; skipped: number }>(base + '/confirm', { method: 'POST', body: JSON.stringify(preview) })
      setPreview(null)
      setFileName('')
      setMessage({ text: `Accounts created: ${result.created}. Already on your roster: ${result.skipped}.` })
      onImported()
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : 'Check the roster and try again.', error: true })
    } finally {
      setBusy(false)
    }
  }

  function editRow(index: number, field: Column, value: string) {
    setPreview(current => current && {
      ...current,
      rows: current.rows.map((row, rowIndex) => index === rowIndex ? { ...row, [field]: value } : row),
    })
  }

  return (
    <details className="panel roster-import">
      <summary className="roster-import-heading">
        <span className="roster-import-icon"><Icon name="users" size={19} /></span>
        <strong>Import students</strong>
        <Icon name="chevron" size={18} />
      </summary>
      <div className="roster-import-body">
        <div className="roster-import-picker">
          <span className="roster-import-icon"><Icon name="file" size={19} /></span>
          <div className="roster-import-file">
            <strong title={fileName || undefined}>{fileName || 'Student roster'}</strong>
            <small id="roster-upload-limits">PDF or CSV · Up to 100 students · 10 MB</small>
          </div>
          <input ref={fileInput} type="file" accept=".csv,.pdf" hidden disabled={busy}
            onChange={event => { void read(event.target.files?.[0]); event.target.value = '' }} />
          <button className="aims-file-trigger" type="button" disabled={busy} aria-describedby="roster-upload-limits"
            onClick={() => fileInput.current?.click()}>
            {fileName ? 'Choose another file' : 'Choose file'}
          </button>
        </div>

        <details className="roster-import-guide">
          <summary>Accepted formats</summary>
          <dl>
            <dt>Official PDF</dt>
            <dd>IT421 Practicum class list with selectable text for the active term.</dd>
            <dt>CSV or simple PDF</dt>
            <dd>Student ID No., Full name, Program, Semester, Email. Gender and Contact Number are optional.</dd>
          </dl>
        </details>

        {preview && (
          <form className="roster-import-preview" onSubmit={event => { event.preventDefault(); void save() }}>
            <header>
              <strong>Review {preview.rows.length} {preview.rows.length === 1 ? 'student' : 'students'}</strong>
              <small>AY {preview.academic_year} · Semester {preview.semester}</small>
            </header>
            <div className="roster-import-table">
              <table>
                <thead><tr>{columns.map(field => <th scope="col" key={field}>{fields[field]}</th>)}</tr></thead>
                <tbody>{preview.rows.map((row, index) => (
                  <tr key={index}>{columns.map(field => {
                    const label = fields[field] + ', row ' + (index + 1)
                    const value = row[field] ?? ''
                    return <td key={field}>{field === 'gender'
                      ? <select aria-label={label} disabled={busy} value={value} onChange={event => editRow(index, field, event.target.value)}>
                          {value && value !== 'male' && value !== 'female' && <option value={value} disabled>Check uploaded gender</option>}
                          <option value="">Not provided</option><option value="male">Male</option><option value="female">Female</option>
                        </select>
                      : <input aria-label={label} required={field !== 'phone'} disabled={busy}
                          type={field === 'email' ? 'email' : field === 'phone' ? 'tel' : 'text'}
                          maxLength={field === 'phone' ? 20 : undefined} value={value}
                          onChange={event => editRow(index, field, event.target.value)} />}
                    </td>
                  })}</tr>
                ))}</tbody>
              </table>
            </div>
            <footer>
              <small>Initial password: student ID.</small>
              <button className="primary-button" disabled={busy}>Create student accounts</button>
            </footer>
          </form>
        )}

        {message?.error
          ? <p className="form-error roster-import-feedback" role="alert">{message.text}</p>
          : <div role="status">
              {(busy || message) && <p className="roster-import-feedback">
                {busy ? (preview ? 'Creating accounts…' : 'Reading roster…') : message?.text}
              </p>}
            </div>}
      </div>
    </details>
  )
}
