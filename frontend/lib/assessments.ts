import type {WritingSnapshot, WritingRun, WritingBlock} from './writing-content'

export type AssessmentKind = 'matches' | 'profile_review' | 'writing_review' | 'writing_outline'
export type AssessmentEvidence = {text: string; source_refs: string[]}
export type AssessmentResult = {
  summary: string
  evidence: AssessmentEvidence[]
  concerns: AssessmentEvidence[]
  actions: string[]
  readers: {perspective: 'balanced'|'sceptical'|'opportunity'|'fit_story'; takeaway: string; impression: string; evidence: AssessmentEvidence[]; concerns: AssessmentEvidence[]}[]
  matches: {opportunity_id: string; status: 'aligned'|'needs_review'|'unknown'; rationale: string; requirements: {text: string; status: 'supported'|'gap'|'unknown'; source_refs: string[]}[]}[]
  outline: {heading: string; points: string[]}[]
  suggestions: {before: string; after: string; reason: string}[]
  rubric: {criterion: string; assessment: string}[]
}
export type AssessmentRecord = {
  assessment_id: string; kind: AssessmentKind; status: 'preview'|'running'|'succeeded'|'failed'|'interrupted'
  route: string; fingerprint: string; stale: boolean; fixture: boolean; created_at: string
  inputs: {profile_version: number; draft_id: string|null; draft_version: number|null; brief_version: number|null; opportunities: {id: string; label: string}[]; data: Record<string, unknown>}
  result: AssessmentResult|null; error: {code: string; message: string}|null
}
export type AssessmentListing = {entries: AssessmentRecord[]; total_count: number; next_offset: number|null}
export function outlineText(result: AssessmentResult): string {
  return result.outline.map(section => `${section.heading}\n${section.points.map(point => `• ${point}`).join('\n')}`).join('\n\n')
}
/** A suggestion must identify exactly one saved passage; ambiguous or stale edits are refused. */
export function applyAssessmentSuggestion(text: string, before: string, after: string): string|null {
  if (!before || !text.includes(before) || text.indexOf(before) !== text.lastIndexOf(before)) return null
  const value = text.replace(before, () => after)
  return [...value].length <= 20000 ? value : null
}

/** Preserve formatting outside the explicitly replaced passage. */
export function applyAssessmentRevision(snapshot: WritingSnapshot, before: string, after: string): WritingSnapshot|null {
  const text = applyAssessmentSuggestion(snapshot.text, before, after)
  if (text === null) return null
  const blocks = snapshot.rich_text.blocks
  if (blocks.map(block=>block.runs.map(run=>run.text).join('')).join('\n') !== snapshot.text) return null
  const start = snapshot.text.indexOf(before), end = start + before.length
  let cursor = 0, first = -1, last = -1, from = 0, to = 0
  for (let i=0;i<blocks.length;i++) {
    const size = blocks[i].runs.reduce((sum,run)=>sum+run.text.length,0)
    if (first < 0 && start <= cursor+size) {first=i;from=start-cursor}
    if (end <= cursor+size) {last=i;to=end-cursor;break}
    cursor += size+1
  }
  if (first<0 || last<0) return null
  function slice(runs: WritingRun[], start: number, end=Infinity): WritingRun[] {
    let at=0
    return runs.flatMap(run=>{const text=run.text.slice(Math.max(0,start-at),Math.max(0,end-at));at+=run.text.length;return text?[{...run,text}]:[]})
  }
  const lines=after.split('\n')
  const replacement: WritingBlock[]=lines.map((line,index)=>({
    type:index===0?blocks[first].type:index===lines.length-1?blocks[last].type:'paragraph',
    runs:[...(index===0?slice(blocks[first].runs,0,from):[]),...(line?[{text:line}]:[]),...(index===lines.length-1?slice(blocks[last].runs,to):[])],
  }))
  const rich_text={schema_version:1 as const,blocks:[...blocks.slice(0,first),...replacement,...blocks.slice(last+1)]}
  if (rich_text.blocks.map(block=>block.runs.map(run=>run.text).join('')).join('\n')!==text) return null
  return {text,rich_text}
}
