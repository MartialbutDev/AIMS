import { useEffect, useState, type FormEvent } from 'react'
import { intakeLabel, loadMyIntakes, loadSkillOptions, saveCompanyPositions, saveCompanySkills, saveIntakeCapacity, type CompanyIntake, type IntakeOption, type IntakeSummary } from '../services/companyIntakeService'
import { IntakeOptionPicker } from './IntakeOptionPicker'
import './company-intake.css'

export function IntakeAvailability({ value }: { value?: IntakeSummary | null }) {
  return <div className="intake-availability"><strong>{intakeLabel(value)}</strong>{value?.capacity != null && <span>{value.remaining} of {value.capacity} slots available · {value.accepted} accepted</span>}</div>
}

type CompanyListField = 'skills_wanted' | 'internship_positions'

const positionOptions: IntakeOption[] = [
  'Web Development Intern', 'IT Support Intern', 'Data Analyst Intern',
  'Software Development Intern', 'UI/UX Design Intern', 'Network Support Intern',
  'Quality Assurance Intern', 'Cybersecurity Intern', 'Database Intern',
  'Graphic Design Intern', 'Digital Marketing Intern', 'Content Writing Intern',
  'Technical Documentation Intern', 'Administrative Intern',
].map(label => ({ label }))

function CompanyListForm({ record, field, options, onSaved }: {
  record: CompanyIntake
  field: CompanyListField
  options: readonly IntakeOption[]
  onSaved: (values: string[]) => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [draft, setDraft] = useState<string[] | null>(null)
  const [query, setQuery] = useState('')
  const values = draft ?? record[field] ?? []
  const editingPositions = field === 'internship_positions'
  const label = editingPositions ? 'Internship positions' : 'Skills wanted'
  const item = editingPositions ? 'position' : 'skill'
  const maxItems = editingPositions ? 20 : 12
  const maxLength = editingPositions ? 120 : 60

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setSaved(false)
    if (query.trim()) {
      setError('Select a suggestion or add your typed ' + item + ' before saving.')
      return
    }
    if (values.length > maxItems || values.some(value => value.length > maxLength || (editingPositions && value.length < 2))) {
      setError(`Enter up to ${maxItems} ${item}s with ${editingPositions ? '2 to ' : 'up to '}${maxLength} characters each.`)
      return
    }
    setError('')
    setBusy(true)
    try {
      const updated = editingPositions
        ? (await saveCompanyPositions(record.company_id, values)).internship_positions
        : (await saveCompanySkills(record.company_id, values)).skills_wanted
      onSaved(updated)
      setDraft(null)
      setSaved(true)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : `Could not save ${item}s.`)
    } finally {
      setBusy(false)
    }
  }
  return <form className="intake-skills" onSubmit={event => void save(event)} aria-busy={busy}>
    <IntakeOptionPicker label={label} item={item} options={options} values={values} query={query}
      maxItems={maxItems} minLength={editingPositions ? 2 : 1} maxLength={maxLength} disabled={busy}
      onQueryChange={text => { setQuery(text); setSaved(false); setError('') }}
      onChange={items => { setDraft(items); setSaved(false); setError('') }} />
    <button className="outline-button" type="submit" disabled={busy}>{busy ? 'Saving…' : `Save ${item}s`}</button>
    {error && <p role="alert" className="intake-error">{error}</p>}
    {saved && <p role="status" className="intake-success">{editingPositions ? 'Positions updated.' : 'Skills updated.'}</p>}
  </form>
}

function CompanyIntakeCard({ record, skillOptions, onSaved, onSkillsSaved, onPositionsSaved }: {
  record: CompanyIntake
  skillOptions: readonly IntakeOption[]
  onSaved: (value: CompanyIntake) => void
  onSkillsSaved: (skills: string[]) => void
  onPositionsSaved: (positions: string[]) => void
}) {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const capacity = Number(new FormData(event.currentTarget).get('capacity'))
    setBusy(true)
    setError('')
    setMessage('')
    try {
      onSaved(await saveIntakeCapacity(record, capacity))
      setMessage('Intern capacity updated.')
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save intern capacity.')
    } finally {
      setBusy(false)
    }
  }
  return <article>
    <h3>{record.company_name}</h3>
    <small>AY {record.academic_year} · Semester {record.semester}</small>
    <IntakeAvailability value={record} />
    <form onSubmit={event => void save(event)} aria-busy={busy}>
      <div className="intake-fields">
        <label>Number of interns<input key={record.version} name="capacity" type="number" required step={1}
          min={Math.max(1, record.accepted)} max={100000} defaultValue={record.capacity ?? ''} disabled={busy} /></label>
        <button className="outline-button" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save capacity'}</button>
      </div>
      {error && <p role="alert" className="intake-error">{error}</p>}
      {message && <p role="status" className="intake-success">{message}</p>}
    </form>
    <CompanyListForm record={record} field="internship_positions" options={positionOptions} onSaved={onPositionsSaved} />
    <CompanyListForm record={record} field="skills_wanted" options={skillOptions} onSaved={onSkillsSaved} />
  </article>
}

export function CompanyIntakeOverview({ revision, onLoaded }: { revision: number; onLoaded?: (values: CompanyIntake[]) => void }) {
  const [result, setResult] = useState<{ revision: number; records: CompanyIntake[]; error: string } | null>(null)
  const [skillOptions, setSkillOptions] = useState<IntakeOption[]>([])
  useEffect(() => {
    const controller = new AbortController()
    void loadSkillOptions(controller.signal).then(options => {
      if (!controller.signal.aborted) setSkillOptions(options)
    }).catch(() => { /* Custom entries remain available if the vocabulary could not load. */ })
    return () => controller.abort()
  }, [])
  const loading = result?.revision !== revision
  const records = !loading ? result!.records : []
  const error = !loading ? result!.error : ''
  useEffect(() => { let active = true; loadMyIntakes().then(values => { if (active) setResult({ revision, records: values, error: '' }) }).catch(e => { if (active) setResult({ revision, records: [], error: e.message }) }); return () => { active = false } }, [revision])
  useEffect(() => {
    if (result?.revision === revision) onLoaded?.(result.records)
  }, [result, revision, onLoaded])
  function update(value: CompanyIntake) {
    setResult(current => current?.revision === revision
      ? { ...current, records: current.records.map(record => record.company_id === value.company_id
        ? { ...value, skills_wanted: record.skills_wanted, internship_positions: record.internship_positions } : record) }
      : current)
  }
  function updateList(companyId: string, field: CompanyListField, values: string[]) {
    setResult(current => current?.revision === revision
      ? { ...current, records: current.records.map(record => record.company_id === companyId
        ? { ...record, [field]: values } : record) }
      : current)
  }
  return <section className="intake-panel"><h2>Intern slots</h2>
    {error && <p role="alert" className="intake-error">{error}</p>}
    {loading ? <p role="status">Loading capacity…</p> : <div className="intake-overview">
      {records.map(record => <CompanyIntakeCard key={record.company_id} record={record} skillOptions={skillOptions} onSaved={update}
        onSkillsSaved={skills => updateList(record.company_id, 'skills_wanted', skills)}
        onPositionsSaved={positions => updateList(record.company_id, 'internship_positions', positions)} />)}
    </div>}
  </section>
}
