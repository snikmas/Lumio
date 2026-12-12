'use client'

import {useEffect, useState} from 'react'
import {useAssessments, type Assessment, type AssessmentKind} from '@/lib/use-assessments'
import {AssessmentOpportunities} from './assessment-opportunities'
import styles from './assessment-panel.module.css'

export function AssessmentResult({record}: {record: Assessment}) {
  const result = record.result
  if (!result) return null
  const label = (id: string) => record.inputs.opportunities.find(item => item.id === id)?.label ?? id
  return <article className={styles.result} aria-label="Saved assessment result">
    <h3>Saved assessment</h3><p>{result.summary}</p>
    {result.evidence.length > 0 && <><h4>Evidence</h4><ul>{result.evidence.map((item, i) => <li key={i}>{item.text}<small>{item.source_refs.join(' · ')}</small></li>)}</ul></>}
    {result.concerns.length > 0 && <><h4>Concerns</h4><ul>{result.concerns.map((item, i) => <li key={i}>{item.text}<small>{item.source_refs.join(' · ')}</small></li>)}</ul></>}
    {result.matches.map(item => <section key={item.opportunity_id}><h4>{label(item.opportunity_id)} · {item.status.replaceAll('_', ' ')}</h4><p>{item.rationale}</p>
      <ul>{item.requirements.map((requirement, i) => <li key={i}><b>{requirement.status}</b> · {requirement.text}<small>{requirement.source_refs.join(' · ')}</small></li>)}</ul></section>)}
    {result.outline.map((item, i) => <section key={i}><h4>{item.heading}</h4><ul>{item.points.map((point, j) => <li key={j}>{point}</li>)}</ul></section>)}
    {result.rubric.map((item, i) => <section key={i}><h4>{item.criterion}</h4><p>{item.assessment}</p></section>)}
    {result.suggestions.map((item, i) => <section key={i}><h4>Suggested revision</h4><p>Original: {item.before}</p><p>Suggestion: {item.after}</p><p>{item.reason}</p></section>)}
    {result.actions.length > 0 && <><h4>Next actions</h4><ul>{result.actions.map((item, i) => <li key={i}>{item}</li>)}</ul></>}
    {record.kind.startsWith('writing_') && <p>Suggestions do not change your draft. Revise it yourself if you agree.</p>}
  </article>
}

export function AssessmentPanel({kind, draftId, profileVersion, draftVersion, briefVersion, disabled = false, showResult = true, onSelected}: {
  kind: AssessmentKind; draftId?: string; profileVersion?: number; draftVersion?: number; briefVersion?: number;
  disabled?: boolean; showResult?: boolean; onSelected?: (record: Assessment | null) => void
}) {
  const flow = useAssessments(kind, draftId)
  const [opportunities, setOpportunities] = useState<string[]>([])
  const [consent, setConsent] = useState(false)
  const record = flow.selected
  const selectionKey = [...opportunities].sort().join(',')
  const previewKey = record?.inputs.opportunities.map(item => item.id).sort().join(',') ?? ''
  const changed = Boolean(record && (
    (profileVersion !== undefined && record.source_versions.profile < profileVersion)
    || (draftVersion !== undefined && record.source_versions.draft !== draftVersion)
    || (briefVersion !== undefined && record.source_versions.brief !== briefVersion)))
  const stale = Boolean(record?.stale || changed)
  const pending = flow.uncertain || record?.status === 'running'
  const blocked = disabled || flow.busy || flow.loading || pending

  useEffect(() => {onSelected?.(record)}, [record, onSelected])
  useEffect(() => {setOpportunities(record?.inputs.opportunities.map(item => item.id) ?? [])}, [record?.assessment_id])
  useEffect(() => {setConsent(false)}, [record, selectionKey, profileVersion, draftVersion, briefVersion, disabled])

  return <section className={styles.panel} aria-label={`${kind.replaceAll('_', ' ')} assessment`} aria-busy={flow.busy}>
    <h2>{kind === 'writing_outline' ? 'AI outline' : kind === 'writing_review' ? 'AI writing feedback' : kind === 'matches' ? 'Compare saved options' : 'Run a profile review'}</h2>
    <p>Assessments use confirmed saved facts and selected sources. They are opinions and do not predict admission.</p>
    {!draftId && <AssessmentOpportunities value={opportunities} onChange={setOpportunities} disabled={blocked}/>}
    {disabled && <p role="status">Save your current text and writing brief, and resolve any save conflict before previewing.</p>}
    <div className={styles.actions}>
      <button type="button" className="primary-button" disabled={blocked || (kind === 'matches' && !opportunities.length)} onClick={() => {setConsent(false); void flow.preview(opportunities)}}>Preview {record ? 'new assessment' : 'assessment'}</button>
      {record && <button type="button" className="outline-button" disabled={flow.busy} onClick={() => {setConsent(false); void flow.refresh()}}>Check saved assessment</button>}
    </div>
    {flow.error && <p role="alert">{flow.error}</p>}
    {flow.uncertain && <p role="alert">The run outcome is unknown. Check the saved assessment before starting another run. The request was not repeated.</p>}
    {record && <>
      <p className={styles.metadata} role="status">Profile v{record.source_versions.profile}{record.source_versions.draft !== null ? ` · draft v${record.source_versions.draft} · brief v${record.source_versions.brief}` : ''} · {record.status} · {record.created_at}{record.fixture ? ' · synthetic fixture result' : ''}</p>
      {stale && <p role="alert">Saved inputs have changed. This assessment is stale; inspect a new preview and consent again. Earlier results remain in history.</p>}
      {record.error && <p role="alert">{record.error.message} ({record.error.code})</p>}
      {record.status === 'running' && <p role="status">The assessment is still running. Check its saved record for the outcome; a new run is blocked.</p>}
      <details className={styles.preview} open={record.status === 'preview'}>
        <summary>Exact assessment input and source references</summary>
        <p>Provider route: <b>{record.route}</b></p>
        <p>Preview fingerprint: <code>{record.fingerprint}</code></p>
        <p>This is the exact saved payload for this run. Contact addresses, original files and unrelated notes are excluded by the service.</p>
        <pre>{JSON.stringify(record.inputs.data, null, 2)}</pre>
      </details>
      {record.status === 'preview' && <>
        <label className={styles.consent}><input type="checkbox" checked={consent} disabled={blocked || stale || (!draftId && selectionKey !== previewKey)} onChange={event => setConsent(event.target.checked)}/>
          I consent to {record.fixture ? 'using this exact synthetic preview' : `sharing this exact preview with ${record.route}`} for this assessment.</label>
        <button type="button" className="primary-button" disabled={blocked || stale || !consent || (!draftId && selectionKey !== previewKey)} onClick={() => {setConsent(false); void flow.run()}}>Run assessment</button>
      </>}
      {showResult && record.status === 'succeeded' && <AssessmentResult record={record}/>}
    </>}
    <details className={styles.history}>
      <summary>Assessment history</summary>
      {flow.loading && <p role="status">Loading assessment history…</p>}
      {flow.historyError && <p role="alert">Assessment history could not be read. {flow.historyError}</p>}
      <button type="button" className="outline-button" disabled={flow.busy || flow.loading} onClick={() => void flow.history(0, !record)}>Reload history</button>
      {!flow.loading && !flow.historyError && !flow.listing.entries.length && <p>No assessments recorded.</p>}
      <ul>{flow.listing.entries.map(item => <li key={item.assessment_id}><button type="button" aria-current={record?.assessment_id === item.assessment_id ? 'true' : undefined} disabled={flow.busy || pending}
        onClick={() => {setConsent(false); void flow.refresh(item.assessment_id)}}>{item.created_at} · profile v{item.source_versions.profile}{item.source_versions.draft !== null ? ` · draft v${item.source_versions.draft} · brief v${item.source_versions.brief}` : ''} · {item.status}{item.stale ? ' · stale' : ''}</button></li>)}</ul>
      {flow.listing.next_offset !== null && <button type="button" className="outline-button" disabled={flow.loading || flow.busy} onClick={() => {if (flow.listing.next_offset !== null) void flow.history(flow.listing.next_offset)}}>Load older assessments</button>}
    </details>
  </section>
}
