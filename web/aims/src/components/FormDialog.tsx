import { useEffect, useId, useRef, type ReactNode } from 'react'
import { Icon } from './Icons'
import './form-dialog.css'

export function FormDialog({ title, busy = false, wide = false, className = '', close, children }: {
  title: string
  busy?: boolean
  wide?: boolean
  className?: string
  close: () => void
  children: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useEffect(() => {
    const element = dialog.current
    if (element && !element.open) element.showModal()
  }, [])

  function dismiss() {
    if (busy) return
    dialog.current?.close()
    close()
  }

  return <dialog ref={dialog} className={`aims-form-dialog ${wide ? 'aims-form-dialog-wide' : ''} ${className}`} aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); dismiss() }}>
    <div className="aims-form-dialog-header">
      <h2 id={titleId}>{title}</h2>
      <button type="button" className="aims-form-dialog-close" aria-label="Close form" disabled={busy} onClick={dismiss} autoFocus>
        <Icon name="close" />
      </button>
    </div>
    <div className="aims-form-dialog-body">{children}</div>
  </dialog>
}
