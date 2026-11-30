import { useEffect, useId, useRef } from 'react'
import { Icon } from '../../components/Icons'
import './document-upload-dialog.css'

export type ActionResult = {
  title: string
  detail?: string
  nextStep?: string
  status?: 'verified' | 'pending' | 'rejected'
  action?: { label: string; onClick: () => void }
}

export function ActionResultDialog({ result, onClose }: { result: ActionResult; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const id = useId()
  const status = result.status ?? 'verified'
  const icon = status === 'pending' ? 'clock' : status === 'rejected' ? 'close' : 'check'

  useEffect(() => {
    const element = dialog.current
    if (element && !element.open) element.showModal()
  }, [])

  function act() {
    dialog.current?.close()
    result.action?.onClick()
  }

  return <dialog ref={dialog} className="student-upload-result" data-status={status}
    aria-labelledby={id + '-title'} aria-describedby={id + '-description'} onClose={onClose}>
    <div className="student-upload-result-icon" aria-hidden="true"><Icon name={icon} size={27} /></div>
    <h2 id={id + '-title'}>{result.title}</h2>
    <div id={id + '-description'}>
      {result.detail && <p>{result.detail}</p>}
      {result.nextStep && <p>{result.nextStep}</p>}
    </div>
    <button type="button" className="primary-button" autoFocus onClick={act}>{result.action?.label ?? 'Done'}</button>
    {result.action && <button type="button" className="student-upload-dismiss" onClick={() => dialog.current?.close()}>Close</button>}
  </dialog>
}
