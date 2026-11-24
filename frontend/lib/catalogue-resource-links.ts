import {localizedLabels, t} from './language'
import type {University} from './catalogue'

export type UniversityResources = University & {
  programme_resource_kind?: 'directory' | 'programme_page' | 'programme_brochure'
  funding_resource_kind?: 'directory' | 'programme_page' | 'award_page' | 'funding_overview'
  gaps?: string[]
}

const programmeLabels = localizedLabels({
  directory: '官方课程目录',
  programme_page: '官方课程页面',
  programme_brochure: '官方课程手册',
})
const fundingLabels = localizedLabels({
  directory: '官方资助目录',
  programme_page: '官方课程页面（资助来源）',
  award_page: '官方奖项页面',
  funding_overview: '官方资助概览',
})

export function universityResourceLinks(university: UniversityResources): {url: string; label: string; scope?: string}[] {
  const {
    programme_directory_url: programme, programme_resource_kind: programmeKind,
    funding_directory_url: funding, funding_resource_kind: fundingKind,
  } = university
  const programmeLabel = (programmeKind && programmeLabels[programmeKind]) || t("官方课程信息")
  const fundingLabel = (fundingKind && fundingLabels[fundingKind]) || t("官方资助信息")
  const links = []
  if (programme && programme === funding) {
    // One URL serves both roles. Prefer the narrower source description if kinds differ.
    const label = programmeKind === 'programme_page' || fundingKind === 'programme_page'
      ? programmeLabels.programme_page : programmeLabel
    return [{url: programme, label, scope: t("课程与资助信息指向同一页面。")}]
  }
  if (programme) links.push({url: programme, label: programmeLabel})
  if (funding) links.push({url: funding, label: fundingLabel})
  return links
}

export function universityCoverageSummary(university: UniversityResources) {
  if (!university.scholarship_directory_count && university.funding_resource_kind === 'programme_page') return t("资助来源限于所列课程页面。")
  if (!university.scholarship_directory_count && university.funding_resource_kind === 'award_page') return t("资助来源限于所列奖项。")
  if (university.programme_directory_count) return undefined
  if (university.programme_resource_kind === 'programme_page' || university.programme_resource_kind === 'programme_brochure') {
    return t("课程来源仅涵盖所列项目。")
  }
  return university.gaps?.[0]
}
