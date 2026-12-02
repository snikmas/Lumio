import type {TurnProgress} from '@/lib/workspace-api'

/** Retained results are evidence of this request, not proof that a business change completed. */
export default function AssistantTurnProgress({progress,english}:{progress:TurnProgress;english:boolean}) {
  const total=progress.successful_tool_results+progress.failed_tool_results+progress.unknown_tool_results
  return <section className="connection-notice" aria-label={english?'Retained turn progress':'本轮已保留进度'}>
    <p>{english
      ?total===0?'No results are retained for this request.':`${progress.successful_tool_results} successful results retained; ${progress.failed_tool_results} failed or cancelled; ${progress.unknown_tool_results} unconfirmed.`
      :total===0?'本次请求尚未保留结果。':`本次请求已保留结果：成功 ${progress.successful_tool_results}，失败或取消 ${progress.failed_tool_results}，未确认 ${progress.unknown_tool_results}。`}</p>
    <p>{english
      ?progress.final_answer_retained?'A reply is retained. A reply alone does not confirm that an application was saved or another change completed.':'No final reply is available for this request.'
      :progress.final_answer_retained?'已保留回复。仅有回复不能确认申请已保存或其他变更已完成。':'本次请求尚无可查看的最终回复。'}</p>
    <p>{english?'Missing results do not prove that nothing changed. Check retained records before continuing.':'没有结果不代表没有发生变更。继续前，请先检查已保留的记录。'}</p>
    <details>
      <summary>{english?'Technical details':'技术详情'}</summary>
      <p>{english?'Retained checkpoint: ':'已保留检查点：'}<code>{progress.pending_stage}</code></p>
      {progress.last_tool&&<p>{english?'Last retained tool: ':'最后保留的工具：'}<code>{progress.last_tool.name||(english?'name unavailable':'名称不可用')}</code> · <code>{progress.last_tool.outcome}</code></p>}
      <p>{english?'These details describe local retained state, not whether the model provider received a request.':'这些详情只描述本地保留的状态，不能说明模型提供方是否已接收请求。'}</p>
    </details>
  </section>
}
