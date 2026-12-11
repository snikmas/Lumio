import type * as responses from './response-schemas'

export type ExploreProgramme = responses.ResponseOf<typeof responses.ExploreProgrammeSchema>

export type ExploreUniversity = responses.ResponseOf<typeof responses.ExploreUniversitySchema>

export type ExploreScholarship = responses.ResponseOf<typeof responses.ExploreScholarshipSchema>

export type ExploreResponse = responses.ResponseOf<typeof responses.ExploreResponseSchema>
