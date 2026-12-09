import { ActivityViewed } from '../../components/ActivityIndicators'
import { FormDialog } from '../../components/FormDialog'
import { useState, type FormEvent } from 'react'
import { filePath, studentApi, studentWrite, type Deployment, type Journal, type Page } from '../../services/studentService'
import { Badge, Empty, FilePreview, Heading, Loading, Notice, Pagination, StudentLink } from './StudentUI'
import { useStudentAction, useStudentLoad } from './studentHooks'
import { ActionResultDialog, type ActionResult } from './ActionResultDialog'
import { journalResult } from './studentSubmissionResults'

export function StudentJournals() {
  const [page, setPage] = useState(1)
  const [preview, setPreview] = useState<Journal | null>(null)
  const [editor, setEditor] = useState<'new' | Journal | null>(null)
  const [result, setResult] = useState<ActionResult | null>(null)
  const [notice, setNotice] = useState('')
  const state = useStudentLoad(async () => {
    const [records, deployment] = await Promise.all([
      studentApi<Page<Journal>>(`/journals/?page=${page}&limit=20`),
      studentApi<{ deployment: Deployment | null }>('/deployments/my'),
    ])
    return { records, deployment: deployment.deployment }
  }, [page])
  const action = useStudentAction(state.refresh)
  const deployed = state.data?.deployment?.status.toLowerCase() === 'deployed' && state.data.deployment.attendance_available !== false
  const draft = editor === 'new' ? null : editor

  function openEditor(value: 'new' | Journal) {
    action.setError('')
    setNotice('')
    setEditor(value)
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!editor || !deployed || action.busy) return
    const body = new FormData(event.currentTarget)
    const submit = body.get('submit') === 'true'
    const write = draft
      ? () => studentWrite<Journal>(`/journals/${filePath(draft.id)}`, {
          title: body.get('title'), summary: body.get('summary'), ...(submit ? { status: 'submitted' } : {}),
        }, 'PUT')
      : () => studentWrite<Journal>('/journals/', body)
    void action.run(write, saved => {
      setEditor(null)
      if (submit) setResult(journalResult(saved.week))
      else setNotice(draft ? 'Journal updated.' : 'Journal draft saved.')
    })
  }

  function replace(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!draft || !deployed || action.busy) return
    const form = event.currentTarget
    void action.run(() => studentWrite<Journal>(`/journals/${filePath(draft.id)}/file`, new FormData(form), 'PUT'), saved => {
      form.reset()
      setResult(journalResult(saved.week, true))
    })
  }

  function deleteDraft() {
    if (!draft || !deployed || action.busy || !window.confirm('Delete this journal?')) return
    void action.run(() => studentWrite(`/journals/${filePath(draft.id)}`, undefined, 'DELETE'), () => {
      setEditor(null)
      setNotice('Journal deleted.')
    })
  }

  const records = state.data?.records
  return <>
    <ActivityViewed categories={['journals']} revision={records?.items.map(item => `${item.id}:${item.status}`).join('|')}
      ready={Boolean(records) && !state.loading} recordIds={records?.items.map(record => record.id) || []} />
    <Heading title="Weekly journals" description="Upload one PDF per journal entry. Use the same week number for entries from the same week." />
    <Notice error={state.error || (!editor ? action.error : '')} message={notice}
      retry={editor ? undefined : action.retrySubmission} retrying={action.retrying} />
    {state.loading ? <Loading /> : records && <>
      {!deployed && <p className="sw-notice">Journal changes require an active deployment. <StudentLink to="pre-deployment">View deployment status</StudentLink></p>}
      <section className="sw-card">
        <div className="sw-section-head">
          <h2>Journal history</h2>
          <button className="primary-button" disabled={!deployed || action.busy} onClick={() => openEditor('new')}>New journal entry</button>
        </div>
        {records.items.map(journal => <article className="sw-document" key={journal.id}>
          <div>
            <p className="sw-eyebrow">WEEK {journal.week}</p>
            <h3>{journal.title}</h3>
            <Badge value={journal.status} />
            <p>{journal.summary}</p>
            {journal.feedback && <p className="sw-notice">Coordinator feedback: {journal.feedback}</p>}
            <div className="sw-actions">
              <button disabled={action.busy} onClick={() => setPreview(journal)}>View PDF</button>
              {deployed && journal.status === 'draft' &&
                <button disabled={action.busy} onClick={() => openEditor(journal)}>Edit draft</button>}
            </div>
            {journal.status === 'rejected' && <p>Use the new journal form to submit a correction. The rejected entry stays in your history.</p>}
          </div>
        </article>)}
        {!records.items.length && <Empty>No journals yet.</Empty>}
        <Pagination page={page} total={records.total} change={setPage} />
      </section>
    </>}
    {editor && <FormDialog title={draft ? `Edit week ${draft.week} draft` : 'New journal entry'}
      busy={action.retrying} close={() => setEditor(null)}>
      <Notice error={action.error} retry={action.retrySubmission} retrying={action.retrying} />
      <form className="sw-form" onSubmit={save}>
        {!draft && <label>Week number<input type="number" name="week" min={1} max={52} required disabled={action.busy} /></label>}
        <label>Title<input name="title" defaultValue={draft?.title} minLength={2} maxLength={255} required disabled={action.busy} /></label>
        <label>Summary<textarea name="summary" defaultValue={draft?.summary} maxLength={500} disabled={action.busy} /></label>
        {!draft && <label>Journal file (PDF, JPG or PNG)<input type="file" name="file" accept=".pdf,.jpg,.jpeg,.png" required disabled={action.busy} /></label>}
        <label>Save as<select name="submit" disabled={action.busy}>
          <option value="false">Draft</option><option value="true">Submitted for coordinator review</option>
        </select></label>
        <button className="primary-button" disabled={action.busy}>Save journal</button>
      </form>
      {draft && <>
        <hr />
        <form className="sw-form" onSubmit={replace}>
          <label>Replace journal file<input type="file" name="file" accept=".pdf,.jpg,.jpeg,.png" required disabled={action.busy} /></label>
          <button className="outline-button" disabled={action.busy}>Replace file</button>
        </form>
        <button className="sw-danger" disabled={action.busy} onClick={deleteDraft}>Delete journal</button>
      </>}
    </FormDialog>}
    {result && <ActionResultDialog result={result} onClose={() => setResult(null)} />}
    {preview && <FilePreview path={`/journals/${filePath(preview.id)}/file`} name={`Week-${preview.week}-journal.pdf`} close={() => setPreview(null)} />}
  </>
}
