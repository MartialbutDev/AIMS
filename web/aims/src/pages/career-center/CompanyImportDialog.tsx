import { useState, type FormEvent } from 'react'
import { FormDialog } from '../../components/FormDialog'
import { apiRequest } from '../../services/apiClient'
import './company-import.css'

const fields = ['Company/Agency Name', 'Nature of Business', 'USTP Coverage', 'Nature of Partnership', 'Address',
  'MOA Notarized', 'Year Notarized', 'Effectivity (Years)', 'Contact Person']

type Row = {
  row: number
  cells: string[]
  status: 'ready' | 'review' | 'invalid' | 'existing'
  errors: string[]
  warnings: string[]
}

type Receipt = { created: number; skipped: number[] }
const labels = { ready: 'Ready', review: 'Check fields', invalid: 'Needs correction', existing: 'Already registered' }

export function CompanyImportDialog({ close, onImported }: { close: () => void; onImported: () => void }) {
  const [rows, setRows] = useState<Row[]>([])
  const [selected, setSelected] = useState<number[]>([])
  const [edits, setEdits] = useState<Record<number, string[]>>({})
  const [expanded, setExpanded] = useState<number | null>(null)
  const [filter, setFilter] = useState<'all' | Row['status']>('all')
  const [reviewed, setReviewed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [usedOcr, setUsedOcr] = useState(false)
  const [error, setError] = useState('')
  const [receipt, setReceipt] = useState<Receipt | null>(null)
  const ready = rows.filter(row => row.status === 'ready')

  async function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const form = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    setReceipt(null)
    setRows([])
    setSelected([])
    setReviewed(false)
    setEdits({})
    setExpanded(null)
    setFilter('all')
    try {
      const data = await apiRequest<{ rows: Row[]; used_ocr: boolean }>('/api/v1/companies/imports/preview', { method: 'POST', body: form })
      setRows(data.rows)
      setUsedOcr(data.used_ocr)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to read the company list.')
    } finally {
      setBusy(false)
    }
  }

  async function save() {
    if (busy || !reviewed || !selected.length) return
    setBusy(true)
    setError('')
    try {
      const items = rows.filter(row => selected.includes(row.row))
        .map(row => ({ row: row.row, cells: edits[row.row] ?? row.cells, reviewed }))
      const result = await apiRequest<Receipt>('/api/v1/companies/imports', { method: 'POST', body: JSON.stringify({ items }) })
      setReceipt(result)
      setSelected([])
      onImported()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to save the selected companies.')
    } finally {
      setBusy(false)
    }
  }

  function edit(row: Row, index: number, value: string) {
    setReviewed(false)
    setEdits(current => ({ ...current, [row.row]: (current[row.row] ?? row.cells).map((cell, i) => i === index ? value : cell) }))
  }

  return <FormDialog title="Import Companies" wide busy={busy} close={close} className="cc-company-import">
    <form className="cc-import-upload" onSubmit={event => void preview(event)}>
      <label>Company list
        <input type="file" name="file" accept=".xlsx,.csv,.pdf" disabled={busy} required />
        <small>Excel, CSV, or PDF · Up to 500 companies and 10 MB</small>
      </label>
      <button className="cc-button cc-button-secondary" disabled={busy}>Preview file</button>
    </form>
    {busy && <p role="status">Processing company list…</p>}
    {error && <p className="cc-alert cc-alert-error" role="alert">{error}</p>}
    {receipt ? <div className="cc-alert cc-alert-success" role="status">
      {receipt.created} {receipt.created === 1 ? 'company saved' : 'companies saved'}.
      {receipt.skipped.length > 0 && <> Existing companies skipped on rows {receipt.skipped.join(', ')}.</>}
      {' '}Open a company to verify its MOA and set term capacity.
    </div> : rows.length > 0 && <>
      {usedOcr && <p className="cc-alert" role="status">This PDF used OCR. Compare the extracted fields with the original before selecting rows.</p>}
      <div className="cc-import-toolbar">
        <label>Filter rows
          <select value={filter} disabled={busy} onChange={event => setFilter(event.target.value as typeof filter)}>
            <option value="all">All {rows.length} rows</option>
            {Object.entries(labels).map(([key, label]) => <option key={key} value={key}>
              {label} ({rows.filter(row => row.status === key).length})
            </option>)}
          </select>
        </label>
        <button className="cc-button cc-button-secondary" type="button" disabled={busy || !ready.length}
          onClick={() => { setReviewed(false); setSelected(current => [...new Set([...current, ...ready.map(row => row.row)])]) }}>
          Select ready rows
        </button>
      </div>
      <ul className="cc-import-list">
        {rows.filter(row => filter === 'all' || row.status === filter).map(row => {
          const cells = edits[row.row] ?? row.cells
          const name = cells[0] || 'Unnamed company'
          return <li key={row.row}>
            <div className="cc-import-row">
              <input type="checkbox" aria-label={'Select ' + name + ', row ' + row.row} checked={selected.includes(row.row)}
                disabled={busy || row.status === 'existing' || (row.status === 'invalid' && !edits[row.row])}
                onChange={event => {
                  const checked = event.target.checked
                  setReviewed(false)
                  setSelected(current => checked ? [...current, row.row] : current.filter(id => id !== row.row))
                }} />
              <div><strong>{name}</strong><small>Row {row.row} · {edits[row.row] ? 'Edited' : labels[row.status]}</small></div>
              <button type="button" className="cc-button cc-button-secondary" aria-expanded={expanded === row.row}
                onClick={() => setExpanded(expanded === row.row ? null : row.row)}>
                {expanded === row.row ? 'Hide fields' : 'Review fields'}
              </button>
            </div>
            {expanded === row.row && <div className="cc-import-fields">
              {!edits[row.row] && [...row.errors, ...row.warnings].map(message => <p key={message}>{message}</p>)}
              {fields.map((label, i) => <label key={label}>{label}
                <textarea rows={i === 4 || i === 8 ? 2 : 1} maxLength={1500} value={cells[i]} disabled={busy || row.status === 'existing'}
                  onChange={event => edit(row, i, event.target.value)} />
              </label>)}
            </div>}
          </li>
        })}
      </ul>
      <div className="cc-import-confirm">
        <label><input type="checkbox" checked={reviewed} disabled={busy || !selected.length}
          onChange={event => setReviewed(event.target.checked)} /> I reviewed the selected company details.</label>
        <small>Imported companies stay closed to applications until their MOA and term intake are set.</small>
        <button type="button" className="cc-button cc-button-primary" disabled={busy || !reviewed || !selected.length}
          onClick={() => void save()}>Import selected ({selected.length})</button>
      </div>
    </>}
  </FormDialog>
}
