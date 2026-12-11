import type { Chat,ResearchJob } from './workspace-api'

export function researchJobMatchesChat(chat: Chat | null, job: ResearchJob) {
  if (!chat || chat.session_id !== job.chat_id || job.workflow_revision !== job.current_workflow_revision) return false
  // The context token was computed with the active summary. The separate
  // workflow list may already reflect a newer worker transition.
  const active = chat.workflow_summary
  const workflow = active?.workflow_id === job.workflow_id
    ? active : chat.workflows.find(item => item.workflow_id === job.workflow_id)
  if (!workflow) return false
  return workflow.workflow_revision === job.workflow_revision && workflow.phase === job.workflow_phase
    && (job.state !== 'awaiting_clarification'
      || workflow.pending_clarification?.question_revision === job.clarification?.question_revision)
}
