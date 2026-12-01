import type { ReactNode } from 'react'

export function StudentCompanyCard({ name, industry, address, availability, children, onDetails, onOpen, disabled }: {
  name: string
  industry?: string | null
  address?: string | null
  availability: ReactNode
  children?: ReactNode
  onDetails?: () => void
  onOpen?: () => void
  disabled?: boolean
}) {
  return <article className="sw-card">
    <p className="sw-eyebrow">{industry || 'Industry partner'}</p>
    <h2>{name}</h2>
    {address && <p>{address}</p>}
    {availability}
    {onDetails
      ? <div className="sw-actions"><button type="button" className="outline-button" aria-haspopup="dialog" onClick={onDetails}>Company details</button></div>
      : <details className="student-upload-help"><summary>Company details</summary>{children}</details>}
    {onOpen && <button type="button" className="primary-button" aria-haspopup="dialog" disabled={disabled} onClick={onOpen}>View &amp; apply</button>}
  </article>
}
