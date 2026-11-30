import { useEffect, useState } from 'react'
import { apiRequest } from '../../services/apiClient'
import type { CareerCompany } from '../../services/careerCenterService'

const pageSize = 30

export function ActiveCompaniesPage() {
  const [companies, setCompanies] = useState<CareerCompany[]>([])
  const [page, setPage] = useState(0)
  const [refresh, setRefresh] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  useEffect(() => {
    const request = new AbortController()
    setLoading(true)
    setError('')
    apiRequest<CareerCompany[]>(`/api/v1/companies/?skip=${page * pageSize}&limit=${pageSize}`, { signal: request.signal })
      .then(rows => { if (!request.signal.aborted) setCompanies(rows) })
      .catch(() => { if (!request.signal.aborted) setError('Could not load active companies.') })
      .finally(() => { if (!request.signal.aborted) setLoading(false) })
    return () => request.abort()
  }, [page, refresh])
  return <section className="workspace-page">
    <header className="workspace-page-heading"><h1>Active companies</h1></header>
    {loading ? <p role="status">Loading companies…</p> : error
      ? <p role="alert">{error} <button className="outline-button" onClick={() => setRefresh(value => value + 1)}>Retry</button></p>
      : companies.map(company => <details className="panel account-form" key={company.id}>
        <summary><strong>{company.name}</strong></summary>
        <dl>
          {([['Industry', company.industry], ['Address', company.address], ['Coverage', company.ustp_coverage],
            ['Partnership', company.nature_of_partnership], ['Contact', company.contact_person], ['Email', company.contact_email],
            ['Phone', company.contact_phone], ['Website', company.website], ['MOA reference', company.moa_reference],
            ['MOA expiration', company.moa_expires_at]] as const).map(([label, value]) => value &&
              <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
        </dl>
      </details>)}
    {!loading && !error && companies.length === 0 && <p>No active companies on this page.</p>}
    <nav aria-label="Company pages">
      <button className="outline-button" disabled={loading || page === 0} onClick={() => setPage(value => value - 1)}>Previous</button>
      <button className="outline-button" disabled={loading || !!error || companies.length < pageSize} onClick={() => setPage(value => value + 1)}>Next</button>
    </nav>
  </section>
}
