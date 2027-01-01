import type {TurnProgress} from '@/lib/workspace-api'
import styles from './assistant-turn-progress.module.css'

/** A retained result or reply is not proof that a change took effect. */
export default function AssistantTurnProgress({progress, english, running = false, showState = true}: {
  progress: TurnProgress
  english: boolean
  running?: boolean
  showState?: boolean
}) {
  const {successful_tool_results: successful, failed_tool_results: failed, unknown_tool_results: unknown,
    pending_stage: stage, last_tool: last, final_answer_retained: hasReply} = progress
  const total = successful + failed + unknown
  // An interrupted tool may have acted before its result was recorded.
  const checkFirst = !running && (total > 0 || stage === 'tool' || stage === 'unknown')
  const reply = hasReply
    ? english ? 'Reply retained. This does not confirm changes.' : '已保留回复，不代表更改已生效。'
    : running
      ? english ? 'Wren is working on your reply.' : '小渡正在回复。'
      : english ? 'Reply unfinished.' : '回复未完成。'

  return <section className={styles.progress} aria-label={english ? 'Retained turn progress' : '本轮已保留进度'}>
    <p>{(showState || hasReply) && reply}
      {checkFirst && (english ? ' Check records before repeating any action.' : '重复操作前，请先核对记录。')}
      {!running && !hasReply && !checkFirst && (english ? ' Your saved work is still available.' : '已保存的工作仍可查看。')}
    </p>
    <details key={progress.current_human_message_id}>
      <summary>{total > 0
        ? english ? `${total} retained ${total === 1 ? 'result' : 'results'}` : `已保留 ${total} 条结果`
        : english ? 'Technical details' : '技术详情'}</summary>
      {successful > 0 && <p>{english ? `${successful} successful ${successful === 1 ? 'result' : 'results'}` : `成功 ${successful}`}</p>}
      {failed > 0 && <p>{english ? `${failed} failed or cancelled` : `失败或取消 ${failed}`}</p>}
      {unknown > 0 && <p>{english ? `${unknown} unconfirmed` : `未确认 ${unknown}`}</p>}
      <p>{english ? 'Retained checkpoint: ' : '已保留检查点：'}<code>{stage}</code></p>
      {last && <p>{english ? 'Last retained tool: ' : '最后保留的工具：'}<code>{last.name || (english ? 'name unavailable' : '名称不可用')}</code> · <code>{last.outcome}</code></p>}
      <p>{english ? 'Local records cannot confirm whether the provider received the request.' : '本地记录无法确认模型服务商是否收到了请求。'}</p>
    </details>
  </section>
}
