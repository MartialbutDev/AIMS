import { useEffect, useId, useState, type KeyboardEvent } from 'react'
import type { IntakeOption } from '../services/companyIntakeService'
import { Icon } from './Icons'

const searchKey = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase()
const terms = (option: IntakeOption) => [option.label, ...(option.aliases ?? [])].map(searchKey)

export function IntakeOptionPicker({ label, item, options, values, query, onQueryChange, onChange, maxItems, maxLength, minLength, disabled }: {
  label: string
  item: string
  options: readonly IntakeOption[]
  values: string[]
  query: string
  onQueryChange: (text: string) => void
  onChange: (values: string[]) => void
  maxItems: number
  maxLength: number
  minLength: number
  disabled: boolean
}) {
  const id = useId()
  const listId = id + '-options'
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const input = query.trim()
  const search = searchKey(query)
  const atLimit = values.length >= maxItems
  const isOpen = open && !disabled && !atLimit
  const optionKeys = new Map<string, string>()
  for (const option of options) {
    for (const term of terms(option)) optionKeys.set(term, searchKey(option.label))
  }
  const keyFor = (value: string) => optionKeys.get(searchKey(value)) ?? searchKey(value)
  const selected = new Set(values.map(keyFor))
  const exactMatch = options.find(option => terms(option).includes(search))
  const alreadySelected = search !== '' && selected.has(keyFor(input))
  const suggestions = options
    .map(option => ({ option, keys: terms(option) }))
    .filter(({ option, keys }) => !selected.has(keyFor(option.label)) && keys.some(key => key.includes(search)))
    .sort((a, b) => Number(b.keys.includes(search)) - Number(a.keys.includes(search))
      || Number(b.keys.some(key => key.startsWith(search))) - Number(a.keys.some(key => key.startsWith(search))))
    .slice(0, 7)
    .map(({ option }) => ({ value: option.label, custom: false }))
  const custom = input.length >= minLength && !exactMatch && !alreadySelected
    ? { value: input, custom: true } : undefined
  const choices = custom ? [...suggestions, custom] : suggestions

  useEffect(() => {
    if (isOpen && active >= 0) document.getElementById(listId + '-' + active)?.scrollIntoView({ block: 'nearest' })
  }, [active, isOpen, listId])

  function add(value: string) {
    if (disabled || atLimit || selected.has(keyFor(value))) return
    onChange([...values, value])
    onQueryChange('')
    setActive(-1)
  }

  function handleKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape' && isOpen) {
      event.preventDefault()
      setOpen(false)
      setActive(-1)
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      setOpen(true)
      if (choices.length) {
        setActive(index => {
          if (!isOpen || index < 0) return event.key === 'ArrowDown' ? 0 : choices.length - 1
          return (index + (event.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length
        })
      }
    } else if (event.key === 'Enter' && (isOpen || input)) {
      event.preventDefault()
      const choice = (isOpen ? choices[active] : undefined)
        ?? choices.find(option => !option.custom && option.value === exactMatch?.label) ?? custom
      if (choice) add(choice.value)
      else setOpen(true)
    }
  }

  return <div className="intake-picker">
    <label htmlFor={id}>{label}</label>
    {values.length > 0 && <ul className="intake-picker-tags" aria-label={'Selected ' + item + 's'}>
      {values.map((value, index) => <li key={value}>
        <span>{value}</span>
        <button type="button" disabled={disabled} aria-label={'Remove ' + value}
          onClick={() => onChange(values.filter((_, position) => position !== index))}>
          <Icon name="close" size={16} />
        </button>
      </li>)}
    </ul>}
    <div className="intake-picker-control">
      <input id={id} type="text" role="combobox" aria-autocomplete="list" aria-expanded={isOpen}
        aria-controls={isOpen ? listId : undefined}
        aria-activedescendant={isOpen && choices[active] ? listId + '-' + active : undefined}
        aria-describedby={id + '-hint'}
        autoComplete="off" maxLength={maxLength} disabled={disabled || atLimit}
        placeholder={atLimit ? 'Selection limit reached' : 'Search or add a ' + item}
        value={query} onFocus={() => setOpen(true)} onClick={() => setOpen(true)}
        onBlur={() => { setOpen(false); setActive(-1) }}
        onChange={event => { onQueryChange(event.target.value); setOpen(true); setActive(-1) }}
        onKeyDown={handleKey} />
      {isOpen && <div className="intake-picker-menu">
        <ul id={listId} role="listbox" aria-label={label + ' suggestions'}>
          {choices.map(({ value, custom: isCustom }, index) => <li id={listId + '-' + index}
            key={value} role="option" aria-selected={active === index}
            onMouseDown={event => event.preventDefault()} onClick={() => add(value)}>
            {isCustom ? 'Add \u201c' + value + '\u201d' : value}
          </li>)}
        </ul>
        {!choices.length && <p role="status">
          {alreadySelected ? 'Already selected.' : input ? 'Enter at least ' + minLength + ' characters.' : 'Type to add an entry.'}
        </p>}
      </div>}
    </div>
    <small id={id + '-hint'} className="intake-hint">{values.length} of {maxItems} selected</small>
  </div>
}
