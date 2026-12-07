// Synthetic content only: not university evidence or collection acceptance.
const checked = '2026-12-05T09:00:00Z'
const official = 'https://navigation-fixture.example.invalid/about'
const photo = number => ({id: `photo-${number}`, storage: 'local', status: 'ready', rights_status: 'reusable_licensed',
  title: `File:Synthetic campus ${number}.jpg`, alt: `Synthetic campus courtyard ${number}`, author: `Fixture photographer ${number}`,
  source_page: `https://commons.wikimedia.org/wiki/File:Fixture_${number}.jpg`, license: 'CC BY-SA 4.0',
  license_url: 'https://creativecommons.org/licenses/by-sa/4.0/', local_edits: 'No edits to the downloaded photo.',
  local_path: `/universities/gallery/tideline/fixture-${number}.jpg`, checked_at: checked})
const enrichment = {key: 'tideline', name: 'Tideline Engineering University', photos: [photo(1), photo(2), {
  id: 'official-reference', storage: 'remote_reference', status: 'remote_reference', rights_status: 'unknown',
  title: 'Official campus source', alt: 'Official campus view', author: 'Institution', checked_at: checked,
  source_page: 'https://navigation-fixture.example.invalid/campus', image_url: 'https://navigation-fixture.example.invalid/never-hotlink.jpg',
  rights_note: 'Reuse rights have not been established; view on the official website.',
}], facts: [
  {field: 'admissions_url', value: 'https://navigation-fixture.example.invalid/admissions', source_key: 'official'},
  {field: 'contact_url', value: 'https://navigation-fixture.example.invalid/contact', source_key: 'official'},
  {field: 'student_life_overview', value: 'Libraries and student societies.', source_key: 'official'},
  {field: 'official_website', value: 'https://navigation-fixture.example.invalid/', source_key: 'official'},
  {field: 'address', value: '1 Synthetic Campus Road', source_key: 'official'},
  {field: 'campus_url', value: 'https://navigation-fixture.example.invalid/campus', source_key: 'official'},
  {field: 'founded_year', value: 1901, source_key: 'reference', scope: 'Predecessor school founded in 1901; current institution formed by merger in 2001.'},
  {field: 'about_url', value: official, source_key: 'official'},
  {field: 'campus_overview', value: 'A synthetic riverside campus.', source_key: 'official'},
  {field: 'student_life_url', value: 'https://navigation-fixture.example.invalid/student-life', source_key: 'official'},
  {field: 'institution_type', value: 'Synthetic public university', source_key: 'official'},
  {field: 'description', value: '原文の学校紹介。', source_key: 'official', scope: 'Institutional summary only.'},
], sources: [
  {key: 'official', url: official, kind: 'official', status: 'retrieved', checked_at: checked},
  {key: 'reference', url: 'https://en.wikipedia.org/wiki/Fixture', kind: 'reference', status: 'retrieved', checked_at: checked},
], gaps: ['INTERNAL AUDIT GAP MUST NOT RENDER']}
const award = {title: 'Synthetic Research Award', url: 'https://navigation-fixture.example.invalid/award', source_url: 'https://navigation-fixture.example.invalid/funding'}
const detail = {...award, university_id: 'tideline', checked_on: '2026-12-05', published_title_years: ['2025'],
  call_status: 'historical_closed_call', scope_note: '2025 entrants only; not evidence of a current call.',
  reviewed_facts: {benefit: {amount: 5000, currency: 'GBP', period: 'first academic year', caveat: 'Tuition only; not living costs.'},
    eligibility: ['Research applicants only', 'No eligibility decision has been made.'],
    routes: [{route: 'Faculty nomination', application_window: '2025-01-01 to 2025-02-01'}],
    application_route: 'Separate faculty nomination; no automatic award.', amount_caveat: 'Not a whole-programme award.'},
  provenance: [{url: award.url, source_url: award.source_url, checked_on: '2026-12-05', evidence_quote: 'LONG INTERNAL QUOTE MUST NOT RENDER'}]}
const listingAward = {...award, checked_on: '2026-12-06', scope_note: 'Listing scope: external research study only; not an Auckland admission award.',
  call_status: 'historical_closed_call', destination_is_external: true, destination_country: 'China'}
const exploreAward = {...listingAward, id: 'synthetic-external-award', university_id: 'synthetic-listing-university',
  university_name: 'Synthetic Listing University', listing_country: 'New Zealand', country: 'China', applicant_scope: null,
  not_expected_for_new_entrants_in: null, closes_on: null, opportunity_id: null, details: detail, details_status: 'available'}
module.exports = {enrichment, award, detail, photo, listingAward, exploreAward}
