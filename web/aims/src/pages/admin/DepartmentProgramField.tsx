import { PROGRAM_CATALOG } from '../../services/academicRequirementsService'

export function DepartmentProgramField({ value, onChange, disabled, required = true }: {
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  required?: boolean
}) {
  return <label className="manage-user-wide">{required ? 'Department program' : 'Academic program (optional)'}
    <select required={required} value={value} disabled={disabled} onChange={event => onChange(event.target.value)}>
      <option value="">{required ? 'Choose a program' : 'No program selected'}</option>
      {PROGRAM_CATALOG.map(program => <option key={program.code} value={program.code}>{program.code} — {program.name}</option>)}
    </select>
  </label>
}
