import {applicationStatusText, currentNotice, hitFundingNotice} from '@/lib/application-status-text'
import styles from './application-records.module.css'
import {copy} from '@/lib/preparation-labels'

export default function PreparationNotice({text}: {text: string}) {
  return <>{applicationStatusText(text)}{currentNotice(text) === hitFundingNotice && <>
    {' '}<a className={styles.guideLink} href="https://studyathit.hit.edu.cn/18367/list.htm" target="_blank" rel="noreferrer">
      {copy('HIT scholarship guide', '哈工大奖学金指南')}
    </a>
  </>}</>
}
