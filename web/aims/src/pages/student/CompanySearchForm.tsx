import { useId, useState } from 'react'

export function CompanySearchForm({ query, onSearch }: { query: string; onSearch: (query: string) => void }) {
  const id = useId()
  const [value, setValue] = useState(query)
  return <form className="sw-search company-search-form" role="search" onSubmit={event => {
    event.preventDefault()
    onSearch(value.trim())
  }}>
    <label htmlFor={id}>Search companies</label>
    <input id={id} type="search" placeholder="Company name or industry" maxLength={100} value={value} onChange={event => {
      setValue(event.target.value)
      if (!event.target.value.trim() && query) onSearch('')
    }} />
    <button type="submit" className="primary-button">Search</button>
    {(query || value) && <button type="button" className="outline-button" onClick={() => {
      setValue('')
      if (query) onSearch('')
    }}>Clear</button>}
  </form>
}
