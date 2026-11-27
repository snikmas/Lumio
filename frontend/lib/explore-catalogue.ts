import type {University} from './catalogue'

export type ExploreProgramme = {
  name: string
  name_en?: string | null
  name_zh?: string | null
  levels: string[]
  url: string | null
  source_key: string | null
  source_url: string | null
  applicant_scope: string | null
  opportunity_id: string | null
}

export type ExploreUniversity = {
  university: University | null
  programme_contributed_match: boolean
  matching_programmes: ExploreProgramme[]
  matching_programme_count: number
}

export type ExploreScholarship = {
  id: string
  title: string
  title_en?: string | null
  title_zh?: string | null
  url: string | null
  source_url: string | null
  university_id: string | null
  university_name: string | null
  country: string | null
  applicant_scope: string | null
  not_expected_for_new_entrants_in: string | number | null
  closes_on: string | null
  opportunity_id: string | null
  checked_on: string | null
}

export type ExploreResponse = {
  items: (ExploreUniversity | ExploreScholarship)[]
  total: number
  offset: number
  limit: number
  facets: {degrees: string[]; subjects: string[]; countries?: string[]}
}
