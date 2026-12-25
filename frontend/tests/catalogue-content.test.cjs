const test = require('node:test')
const assert = require('node:assert/strict')
const {React, render} = require('./component-loader.cjs')
const {UniversityOverview, UniversityContent} = require('../components/university-content.tsx')
const {ScholarshipContent, AwardDestination} = require('../components/scholarship-content.tsx')
const {DirectoryAwardDetail} = require('../components/directory-award-detail.tsx')
const PhotoCredits = require('../components/photo-credits.tsx').default
const {universityPhotoCredits} = require('../lib/university-media.ts')
const {licensedPhotos, scholarshipDetail, scholarshipCallState} = require('../lib/catalogue-content.ts')
const {enrichment, award, detail, photo, listingAward, exploreAward} = require('./catalogue-content-fixture.cjs')

test('university overview puts prose before institution facts, campus life and links while retaining original scoped and dated sources', () => {
  const html = render(UniversityOverview, {enrichment})
  assert.deepEqual([...html.matchAll(/<dt>(.*?)<\/dt>/g)].map(match => match[1]), [
    'Overview', 'Institution type', 'Founding year', 'Address', 'Campus', 'Student life',
    'University website', 'Admissions', 'About the university', 'Campus information', 'Contact', 'Student life information',
  ])
  for (const text of ['原文の学校紹介。', 'Predecessor school founded in 1901', 'merger in 2001', 'Institution source', 'Wikipedia / Wikidata reference', '2026-12-05', '1 Synthetic Campus Road']) assert(html.includes(text), text)
  assert(html.includes('href="https://navigation-fixture.example.invalid/admissions"'))
  assert(!html.includes('INTERNAL AUDIT GAP'))
  assert.equal((html.match(/src="[^"]*fixture-1.jpg"/g) || []).length, 1, 'the information gallery credits the cover once')
})

test('gallery renders only local licensed photos with alt, artist, source, licence and edits', () => {
  const html = render(UniversityOverview, {enrichment})
  for (const text of ['src="/universities/gallery/tideline/fixture-2.jpg"', 'alt="Synthetic campus courtyard 2"', 'Fixture photographer 2', 'CC BY-SA 4.0', 'https://creativecommons.org/licenses/by-sa/4.0/', 'No edits to the downloaded photo.', 'Official photo source']) assert(html.includes(text), text)
  assert(!html.includes('never-hotlink.jpg'))
  const malformed = {...photo(3), local_path: '/universities/gallery/tideline/../other.jpg'}
  assert.equal(licensedPhotos({...enrichment, photos: [malformed]}).length, 0)
  assert.equal(licensedPhotos(null).length, 0)
})

test('optional profile loading keeps fallback hero and core content', () => {
  const html = render(UniversityContent, {universityId: 'one', fallbackHero: React.createElement('p', null, 'Existing campus fallback'),
    children: ({hero, overview}) => React.createElement('section', null, hero, overview, React.createElement('p', null, 'Core programmes'))})
  assert(html.includes('Loading university background and photos'))
  assert(html.includes('Existing campus fallback'))
  assert(html.includes('Core programmes'))
})

test('scholarship renders nested facts and all monetary, scope and date caveats without raw JSON', () => {
  const html = render(ScholarshipContent, {detail})
  for (const text of ['Historical information', '2025 entrants only', '5000', 'GBP', 'first academic year', 'Tuition only; not living costs.', 'Research applicants only', 'Faculty nomination', 'Not a whole-programme award.', '2026-12-05', '2025-02-01']) assert(html.includes(text), text)
  assert(!html.includes('[object Object]'))
  assert(!html.includes('LONG INTERNAL QUOTE'))
  assert(html.includes('href="' + award.source_url + '"'))
  assert(html.includes('href="' + award.url + '"'))
})

test('closed, historical, standing and unknown calls never become open; missing details are not no funding', () => {
  assert.equal(scholarshipCallState('historical_closed_call'), 'historical')
  assert.equal(scholarshipCallState('closed_call'), 'closed')
  assert.equal(scholarshipCallState('published_call', '2020-01-01'), 'closed')
  for (const status of [undefined, 'standing_policy_not_specific_open_call', 'published_call', '2027_named_call_list', 'future_status']) {
    assert.equal(scholarshipCallState(status), 'unverified')
    const html = render(ScholarshipContent, {detail: status ? {...detail, call_status: status} : undefined})
    assert(html.includes('Current application round not verified'))
  }
  assert(render(ScholarshipContent, {}).includes('Award details unverified. Funding may still be available.'))
})

test('details join requires exact award and source identities and rejects ambiguous cross-university matches', () => {
  assert.equal(scholarshipDetail(award, [detail]), detail)
  for (const key of ['title', 'url', 'source_url']) assert.equal(scholarshipDetail({...award, [key]: 'different'}, [detail]), undefined)
  assert.equal(scholarshipDetail(award, [detail, {...detail, university_id: 'other'}]), undefined)
  assert.equal(scholarshipDetail(award), undefined)
})

test('discovery rich detail keeps listing scope/date distinct from destination and dated detail evidence', () => {
  const html = render(DirectoryAwardDetail, {item: exploreAward})
  for (const text of ['External study destination', 'China', 'Listed by', 'Synthetic Listing University', 'New Zealand',
    listingAward.scope_note, 'Historical information', 'Historical closed call', '2026-12-06', '2026-12-05', '5000', 'Tuition only; not living costs.']) assert(html.includes(text), text)
  for (const url of [award.url, award.source_url]) assert(html.includes(`href="${url}"`))
  assert(!html.includes('Synthetic Listing University · China'))
})

test('missing/unavailable/mismatched detail retains canonical scope, status, row date and unknown external destination', () => {
  for (const details_status of ['not_indexed', 'unavailable']) {
    const html = render(DirectoryAwardDetail, {item: {...exploreAward, country: null, details: null, details_status}})
    for (const text of ['External study destination', 'Not verified', 'Synthetic Listing University', 'New Zealand',
      listingAward.scope_note, 'Historical information', 'Historical closed call', '2026-12-06', 'Funding may still be available. Check benefits, eligibility and dates at the official source.']) assert(html.includes(text), text)
    assert(!html.includes('5000'))
    if (details_status === 'unavailable') assert(html.includes('Award details temporarily unavailable.'))
  }
  for (const key of ['title', 'url', 'source_url']) {
    const html = render(DirectoryAwardDetail, {item: {...exploreAward, details: {...detail, [key]: 'different'}}})
    assert(!html.includes('5000'), key)
    assert(html.includes(listingAward.scope_note))
  }
  const baseline = render(AwardDestination, {item: {university_name: 'Baseline University', country: 'United Kingdom'}})
  assert(baseline.includes('Listed by'))
  assert(baseline.includes('United Kingdom'))
  assert(!baseline.includes('External study destination'))
})

test('cover credits render every selected creator, source, licence and edit statement once', () => {
  const html = render(PhotoCredits)
  const escape = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll("'", '&#x27;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  assert.equal((html.match(/<li>/g) || []).length, universityPhotoCredits.length)
  for (const credit of universityPhotoCredits) {
    for (const field of ['university', 'credit', 'localEdits']) assert(html.includes(escape(credit[field])), `${credit.key}: ${field}`)
    for (const field of ['sourceUrl', 'licenseUrl']) assert(html.includes(`href="${escape(credit[field])}"`), `${credit.key}: ${field}`)
  }
})

test('PhD-only project guidance survives opening a directory award without indexed detail',()=>{
  const {engineeringProjectSource}=require('../lib/programme-references.ts')
  const html=render(ScholarshipContent,{context:{url:engineeringProjectSource,checked_on:'2026-11-24'}})
  assert.match(html,/Only for eligible PhD projects/)
  assert.match(html,/Taught master’s courses are excluded/)
  assert.match(html,/2026-11-24/)
  assert.match(html,/2026-12-20/)
  assert.ok(html.includes(engineeringProjectSource))
  assert.doesNotMatch(html,/Funding may still be available/)
})
