import type {WorkspacePage} from './use-workspace-navigation'
import type {HomeJourneyApplication} from './home-journey'

/** Legacy detail URLs remain in their owning workspace section. */
export function workspaceSection(page: WorkspacePage): WorkspacePage {
  if (page === '收藏') return '探索'
  if (page === '文档' || page === '审阅') return '申请'
  return page
}

/** Restore only the local views that still belong to each workspace section. */
export function workspaceFamily(path:string, value:string|undefined) {
  const supported:Record<string,readonly string[]>={explore:['matches','tracker'],profile:['experience'],settings:['help']}
  return value&&supported[path]?.includes(value)?value:''
}

/** Count only recorded requirements, never infer a percentage from a stage. */
export function applicationProgress(applications: readonly Pick<HomeJourneyApplication, 'requirements'>[]) {
  let complete = 0
  let total = 0
  for (const application of applications) {
    total += application.requirements.length
    complete += application.requirements.filter(requirement => requirement.complete).length
  }
  return {complete, total}
}
