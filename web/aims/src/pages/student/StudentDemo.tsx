import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Brand } from '../../components/Brand'
import { FormDialog } from '../../components/FormDialog'
import { CompanySearchForm } from './CompanySearchForm'
import { StudentCompanyCard } from './StudentCompanyCard'
import { Heading, Term, Notice, Loading, Empty } from './StudentUI'
import type { PublicCompany, PublicDirectory } from './studentDemoContent'
import '../../components/company-intake.css'
import './student.css'
import './student-demo.css'

export function GuestCompanyDirectory() {
  const [query, setQuery] = useState('')
  const [offsets, setOffsets] = useState([0])
  const [refresh, setRefresh] = useState(0)
  const [directory, setDirectory] = useState<PublicDirectory | null>(null)
  const [selectedCompany, setSelectedCompany] = useState<PublicCompany | null>(null)
  const [error, setError] = useState(false)
  const offset = offsets[offsets.length - 1]

  useEffect(() => {
    const controller = new AbortController()
    const params = new URLSearchParams({ q: query, offset: String(offset) })
    const base = import.meta.env.VITE_API_BASE_URL ?? ''
    void fetch(`${base}/api/v1/companies/public-directory?${params}`, {
      credentials: 'omit', signal: controller.signal,
    }).then(async response => {
      if (!response.ok) throw new Error('Directory unavailable')
      const page: PublicDirectory = await response.json()
      if (!controller.signal.aborted) setDirectory(page)
    }).catch(() => {
      if (!controller.signal.aborted) setError(true)
    })
    return () => controller.abort()
  }, [query, offset, refresh])

  function load(nextQuery: string, nextOffsets: number[]) {
    setDirectory(null)
    setError(false)
    setQuery(nextQuery)
    setOffsets(nextOffsets)
    setRefresh(value => value + 1)
  }

  return <div className="guest-directory">
    <header className="guest-directory-header"><Brand /><Link className="primary-button" to="/">Back to role selection</Link></header>
    <main className="guest-directory-content">
      <Heading title="Available companies" description="Browse companies accepting interns this term." />
      <CompanySearchForm query={query} onSearch={value => load(value, [0])} />
      {error ? <Notice error="The company directory could not load." retry={() => load(query, offsets)} />
        : !directory ? <Loading />
          : <>
            <Term year={directory.academic_year} semester={directory.semester} />
            {directory.items.length === 0 && <Empty>{query ? 'No available companies match your search.' : 'No companies are accepting interns right now.'}</Empty>}
            <div className="sw-two-col">{directory.items.map(company => <StudentCompanyCard key={company.id}
              name={company.name} industry={company.industry} address={company.address}
              availability={<div className="intake-availability"><strong>Accepting applications</strong><span>{company.remaining_slots} {company.remaining_slots === 1 ? 'slot' : 'slots'} available</span></div>}
              onDetails={() => setSelectedCompany(company)} />)}</div>
            <div className="guest-directory-pages">
              {offsets.length > 1 && <button className="outline-button" onClick={() => load(query, offsets.slice(0, -1))}>Previous</button>}
              {directory.next_offset !== null && <button className="outline-button" onClick={() => load(query, [...offsets, directory.next_offset!])}>Next</button>}
            </div>
          </>}
      {selectedCompany && <FormDialog title={selectedCompany.name} close={() => setSelectedCompany(null)}>
        <dl className="guest-company-details">
          {selectedCompany.industry && <div><dt>Industry</dt><dd>{selectedCompany.industry}</dd></div>}
          {selectedCompany.address && <div><dt>Address</dt><dd>{selectedCompany.address}</dd></div>}
          {selectedCompany.ustp_coverage && <div><dt>USTP coverage</dt><dd>{selectedCompany.ustp_coverage}</dd></div>}
          <div><dt>Available slots</dt><dd>{selectedCompany.remaining_slots}</dd></div>
          <div><dt>MOA status</dt><dd>Valid</dd></div>
        </dl>
      </FormDialog>}
    </main>
  </div>
}
