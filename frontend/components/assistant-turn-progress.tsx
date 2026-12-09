import type {TurnProgress} from '@/lib/workspace-api'

/** Retained results are evidence of this request, not proof that a business change completed. */
export default function AssistantTurnProgress({progress,english,running=false}:{progress:TurnProgress;english:boolean;running?:boolean}) {
  const total=progress.successful_tool_results+progress.failed_tool_results+progress.unknown_tool_results
  return <section className="connection-notice" aria-label={english?'Retained turn progress':'本轮已保留进度'}>
    <p>{english
      ?total===0?'No results are retained for this request.':`${progress.successful_tool_results} successful results retained; ${progress.failed_tool_results} failed or cancelled; ${progress.unknown_tool_results} unconfirmed.`
      :total===0?'本次请求尚未保留结果。':`本次请求已保留结果：成功 ${progress.successful_tool_results}，失败或取消 ${progress.failed_tool_results}，未确认 ${progress.unknown_tool_results}。`}</p>
    <p>{english
      ?progress.final_answer_retained?'A reply is retained. A reply alone does not confirm that an application was saved or another change completed.':running?'Wren is still working on your reply.':'Wren did not finish this reply. Your saved work is still available.'
      :progress.final_answer_retained?'已保留回复。仅有回复不能确认申请已保存或其他变更已完成。':running?'助手仍在处理回复。':'助手未完成回复，已保存的工作仍可查看。'}</p>
    {!running&&<p>{english?'Check retained records, then continue the unfinished reply. Do not repeat a save or other action until its result is checked.':'请检查保留记录，再继续未完成的回复。核对结果前，请勿重复保存或其他操作。'}</p>}
    <details>
      <summary>{english?'Technical details':'技术详情'}</summary>
      <p>{english?'Retained checkpoint: ':'已保留检查点：'}<code>{progress.pending_stage}</code></p>
      {progress.last_tool&&<p>{english?'Last retained tool: ':'最后保留的工具：'}<code>{progress.last_tool.name||(english?'name unavailable':'名称不可用')}</code> · <code>{progress.last_tool.outcome}</code></p>}
      <p>{english?'These details describe local retained state, not whether the model provider received a request.':'这些详情只描述本地保留的状态，不能说明模型提供方是否已接收请求。'}</p>
    </details>
  </section>
}
