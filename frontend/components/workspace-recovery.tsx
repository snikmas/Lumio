import {CloudOff} from 'lucide-react'
import {currentLanguage, t} from '../lib/language'
import type {Workspace} from '@/lib/use-workspace'
import styles from './workspace-recovery.module.css'

export default function WorkspaceRecovery({workspace:w,compact=false}:{workspace:Workspace;compact?:boolean}) {
  const label=currentLanguage()==='en'?'Records out of sync. Show recovery options':'记录未同步，查看恢复选项'
  const operation=w.recoveryOperation
  const actions=<>
    <p>{w.error}</p>
    <button className="outline-button" onClick={()=>{w.clearError();void w.refresh()}}>{t("重新读取记录")}</button>
    {w.uncertain&&<>
      <button className="outline-button" disabled={w.busy} onClick={()=>{if(operation)void w.retryOperation(operation.id,operation.owner)}}>{t("重试同一请求")}</button>
      <button className="outline-button" disabled={w.busy} onClick={()=>{if(operation)w.acknowledgeOperation(operation.id,operation.owner)}}>{t("已检查记录，结束重试")}</button>
    </>}
    <details>
      <summary>{t("恢复选项")}</summary>
      <button className="outline-button" onClick={()=>{w.selectChat(null);w.selectApplication(null)}} disabled={w.busy||w.uncertain}>{t("清除页面选择")}</button>
    </details>
  </>
  if(!compact)return <div className="connection-notice" role="alert">{actions}</div>
  return <>
    <button className={styles.status} title={label} aria-label={label} popoverTarget="records-status">
      <CloudOff size={16} aria-hidden/>
    </button>
    <div id="records-status" className={`connection-notice ${styles.recovery}`} popover="auto">
      {actions}
    </div>
  </>
}
