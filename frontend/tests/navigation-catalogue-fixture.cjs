const assert = require('node:assert/strict')
const {createHash, randomUUID} = require('node:crypto')

const checkedAt = '2026-11-17T09:30:00Z'
const intake = 'September 2027'
const source = 'https://navigation-fixture.example.invalid'
const id = number => `2a5be909-18bc-4773-8c62-${String(number).padStart(12, '0')}`
const institution = {
  university_id: id(1), name: 'Tideline Institute', name_zh: '海汐工程大学',
  country: 'United Kingdom', city: 'Harbour Campus', programme_directory_url: `${source}/courses`,
  funding_directory_url: `${source}/funding`, checked_at: checkedAt,
  coverage_note: 'Synthetic coverage record', funding_coverage: 'indexed_awards', programme_count: 4, award_count: 1,
}

function programme(number, university, programmeName, costs = [], fundingIds = []) {
  const url = `${source}/course/${number}`
  return {
    opportunity_id: id(number), university_id: university.university_id, kind: 'programme', name: programmeName,
    target: {institution: university.name, country: university.country, programme: programmeName, intake, candidate_url: url,
      qualification: 'master', study_mode: 'full_time', campus: university.city},
    fees: costs, evidence: [{evidence_id: id(number + 100), url, excerpt: 'Synthetic source excerpt', mode: 'live', checked_at: checkedAt}],
    unknowns: ['Personal eligibility remains unknown'], mode: 'live', scholarship: null,
    catalogue: {subject: 'Engineering', checked_at: checkedAt, funding_state: 'unknown', funding_ids: fundingIds,
      scope: 'programme', programme_ids: [], costs, requirements: [], application_method: 'Synthetic application instructions',
      deadline: null, coverage_note: 'Synthetic indexed programme'},
  }
}

const tuition = (currency, amount, period) => ({description: 'Tuition', money: {currency, amount}, period, note: 'Synthetic tuition quote'})
const degree = programme(41, institution, 'MSc Tidal Engineering', [tuition('GBP', '12345', 'academic_year')], [id(45)])
const second = programme(42, institution, 'MSc Materials Design', [tuition('EUR', null, 'semester')])
const third = programme(43, institution, 'MSc Field Robotics', [tuition('GBP', '2300', 'semester')])
const fourth = programme(44, institution, 'MSc Environmental Sensing')
const award = {
  ...programme(45, institution, 'Harbour Tuition Discount'), kind: 'scholarship',
  scholarship: {conditions: ['For the named Engineering programme only'], note: 'A tuition discount for the Harbour Campus intake',
    benefits: [{description: '20% tuition discount', tuition_percent: '20'}]},
  catalogue: {...degree.catalogue, funding_ids: [], programme_ids: [degree.opportunity_id], costs: [], scope: 'programme',
    funding_state: 'partial_tuition', provider_category: 'university', benefit_type: 'tuition_discount',
    applicable_scope: 'For the named Engineering programme only', funding_note: '20% tuition discount'},
}
const outside = {...institution, university_id: id(2), name: 'Evergreen College', name_zh: '常青学院', country: 'Canada', programme_count: 1, award_count: 0}
const otherUniversities = Array.from({length: 18}, (_, index) => ({
  ...institution, university_id: id(index + 3), name: `Tideline College ${index + 1}`, name_zh: `海汐学院 ${index + 1}`,
  award_count: 0, programme_count: 1, funding_coverage: 'directory_only',
}))
const universities = [institution, outside, ...otherUniversities]
const entries = [degree, second, third, fourth, award, programme(46, outside, 'MSc Forestry'),
  ...otherUniversities.map((university, index) => programme(50 + index, university, `MSc Coast Studies ${index + 1}`))]
const catalogue = {
  entries, coverage: 'Synthetic programme catalogue', updated_at: checkedAt, total_count: entries.length, next_offset: null,
  preparation: {available: true, mode: 'live', reason: null},
  preparation_by_id: Object.fromEntries(entries.filter(item => item.kind === 'programme').map(item => [item.opportunity_id,
    {available: true, mode: 'live', reason: null, intake, intake_note: null}])),
}
const emptyProfile = {
  version: 0, confirmed_at: null, documents: [],
  fields: {background: '', budget: null, degree_goal: null, destinations: [], education: '', intake_goal: '',
    study_preferences: '', subject_goal: ''},
  extraction: {available: false, reason: 'Document extraction is unavailable. Enter and confirm details manually.'},
}

function application(number, item, nextStep) {
  const draft = {
    target: item.target, requirements: [], evidence: item.evidence, source_gaps: [], requirements_complete: false, scholarships: [],
    next_action: {description: nextStep, reason: 'Synthetic next step', blocker: null},
  }
  return {
    application: {application_id: id(number), version: 1, draft}, documents: [],
    status: {progress: 'Synthetic saved record', blockers: [], unknowns: [], source_modes: ['live'], next_action: draft.next_action},
  }
}

const firstApplication = application(201, degree, '核对海汐工程大学的申请要求')
const secondApplication = application(202, second, '核对材料设计的入学时间')
const previewApplication = application(203, third, '核对现场机器人的官方来源')
const chatId = id(211)
const fixtureRoute = 'fixture'
const previewJob = {
  job_id: id(212), chat_id: chatId, workflow_id: id(214), workflow_revision: 5, current_workflow_revision: 5,
  workflow_phase: 'preview_ready', request_revision: 2, request: {source_url: third.target.candidate_url, intake}, state: 'completed', attempts: 1,
  session_route: fixtureRoute, current_stage: null, last_committed_stage: null,
  allowed_actions: ['show', 'save'], error_code: null, result_ref: id(217), preview: {draft: previewApplication.application.draft},
  result_application_id: null,
}
const blockedJob = {
  ...previewJob, job_id: id(213), workflow_id: id(215), workflow_phase: 'failed', request: {source_url: `${source}/blocked`, intake},
  state: 'failed', allowed_actions: ['show'],
  error_code: 'source_unavailable', failure: {message: '合成官方来源无法访问'}, result_ref: null, preview: undefined,
}
const retainedPreviewJob = {
  ...previewJob, job_id: id(216), workflow_revision: 3, request_revision: 1,
  request: {...previewJob.request, intake: 'September 2026'}, result_ref: id(218), allowed_actions: ['show'],
  preview: {draft: {...previewJob.preview.draft, target: {...third.target, intake: 'September 2026'}}},
}

function researchChatProjection(jobs, activeWorkflowId, bindingRevision, selectedApplicationId) {
  const workflows = jobs.map(job => {
    const active = job.workflow_id === activeWorkflowId
    const workflowActions = job.workflow_phase === 'preview_ready' ? ['show', 'save', 'refresh'] : ['show']
    return {
      workflow_id: job.workflow_id, chat_id: job.chat_id, active,
      workflow_revision: job.current_workflow_revision, request_revision: job.request_revision,
      phase: job.workflow_phase, request: job.request, artifact_ref: job.result_ref,
      label: '合成项目研究任务', pending_clarification: job.clarification ?? null,
      result_application_id: job.result_application_id, saved: Boolean(job.result_application_id),
      progress: {allowed_actions: active ? workflowActions : ['show', 'activate'],
        current_stage: null, execution_state: 'legacy', error_code: job.error_code},
    }
  })
  const summary = workflows.find(workflow => workflow.active) ?? null
  // The server hashes the selection, binding and active summary revision. This synthetic chat has no turns or consent changes.
  const context = [selectedApplicationId, false, activeWorkflowId, bindingRevision, summary?.workflow_revision ?? null, null, 0]
  const contextRevision = createHash('sha256').update(`[${context.map(value => JSON.stringify(value)).join(', ')}]`).digest('hex')
  return {context_revision: contextRevision, active_workflow_id: activeWorkflowId, workflow_binding_revision: bindingRevision,
    selected_application_id: selectedApplicationId, workflow_selection_required: false,
    workflow_summary: summary, workflows}
}

function researchJobList(jobs) {
  return {jobs: jobs.map(({preview, ...job}) => job), limit: 50, has_more: false}
}

function assertResearchSave(payload, job, chat) {
  assert.ok(job.allowed_actions.includes('save'))
  assert.equal(payload.expected_context, chat.context_revision)
  assert.equal(payload.expected_attempt, job.attempts)
  assert.equal(payload.workflow_revision, job.workflow_revision)
  assert.equal(payload.result_ref, job.result_ref)
  assert.match(payload.action_id, /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/)
}

function journeyRecord(detail) {
  if (detail.journey) return detail.journey
  const {application_id, version, draft} = detail.application
  const requirements = draft.requirements.map(r => ({requirement_id: r.requirement_id, text: r.text, complete: false}))
  return {application_id, version, target: draft.target, stage: 'prepare', requirements, closed: false,
    tasks: requirements.map(({requirement_id, text}) => ({kind: 'requirement', requirement_id, text})),
    applicant_reported: false, submission: null, follow_up_at: null, result: null}
}

function workspaceFixture({bookmarks = [], applications = [], activeJob = null, watched = [], scholarshipDirectories = {}, programmeDirectories = {}} = {}) {
  const watchedIds = new Set(watched)
  const removals = new Map()
  const savedUniversities = new Map()
  const failUniversitySaves = new Set()
  const saved = new Map(bookmarks.map(item => [item.opportunity_id, snapshot(item)]))
  const records = new Map(applications.map(detail => [detail.application.application_id, detail]))
  const remaining = activeJob === previewJob ? blockedJob : previewJob
  const jobs = activeJob ? structuredClone([activeJob, remaining, retainedPreviewJob]) : []
  const requests = []
  const unexpected = []
  const failing = new Set()
  const chatSummary = {session_id: chatId, title: 'Synthetic navigation chat', route: fixtureRoute, status: 'idle'}
  let activeWorkflowId = activeJob?.workflow_id ?? null
  let bindingRevision = activeJob ? 2 : 0
  let selectedApplicationId = null
  // The retained preview is a previous job for the same workflow.
  const researchChat = () => researchChatProjection(jobs.slice(0, 2), activeWorkflowId, bindingRevision, selectedApplicationId)

  function snapshot(item) {
    return {opportunity_id: item.opportunity_id, snapshot: item, current: item, note: '', revision: 1, status: 'saved', stale: false}
  }

  function explore(params) {
    const country = params.get('country')
    const matches = (...parts) => parts.filter(Boolean).join(' ').toLowerCase().includes((params.get('query') || '').toLowerCase())
    const universityId = params.get('university_id')
    const programmeOffset = Number(params.get('programme_offset') || 0)
    const schools = universities.filter(u => (!universityId || u.university_id === universityId) && (params.get('tab') === 'scholarships' || !country || u.country === country))
    const items = []
    if (params.get('tab') === 'scholarships') {
      for (const school of schools) {
        const directory = scholarshipDirectories[school.university_id]
        const sourced = (directory?.awards || []).map(row => ({...row, opportunity_id: null}))
        const curated = entries.filter(e => e.kind === 'scholarship' && e.university_id === school.university_id)
          .map(e => ({title: e.name, url: e.target.candidate_url, source_url: e.target.candidate_url, opportunity_id: e.opportunity_id}))
        for (const item of [...sourced, ...curated].filter(row => matches(row.title))) {
          const destination = item.destination_is_external ? item.destination_country ?? null : school.country
          if (country && country !== destination) continue
          const details = directory?.details?.filter(detail => detail.title === item.title && detail.url === item.url && detail.source_url === item.source_url) ?? []
          items.push({applicant_scope:null, not_expected_for_new_entrants_in:null, closes_on:null, ...item, id: item.opportunity_id || createHash('sha256').update(school.university_id + item.title).digest('hex'),
            university_name: school.name, university_id: school.university_id, country: destination, listing_country: school.country,
            checked_on: item.checked_on ?? directory?.checked_on ?? null, details: details.length === 1 ? details[0] : null,
            details_status: directory?.details_status === 'unavailable' ? 'unavailable' : details.length === 1 ? 'available' : 'not_indexed'})
        }
      }
    } else {
      for (const school of schools) {
        const directory = programmeDirectories[school.university_id]
        const sourced = (directory?.programmes || []).map(row => ({opportunity_id:null, applicant_scope:null, url:null, ...row, levels: [row.level, ...(row.additional_levels || [])],
          source_url: directory.sources.find(s => s.key === row.source_key)?.url ?? null,
          checked_on: directory.sources.find(s => s.key === row.source_key)?.checked_on,
          source_scope: directory.sources.find(s => s.key === row.source_key)?.scope}))
        const curated = entries.filter(e => e.kind === 'programme' && e.university_id === school.university_id)
          .map(e => ({source_key:null, source_url:null, applicant_scope:null, name: e.name, levels: [e.target.qualification], url: e.target.candidate_url, subject: e.catalogue.subject, opportunity_id: e.opportunity_id}))
        const programmes = [...curated, ...sourced].filter(row => matches(school.name, school.name_zh, school.country, row.name) &&
          (!params.get('degree') || row.levels.includes(params.get('degree'))) && (!params.get('subject') || row.subject === params.get('subject')))
        if (programmes.length) items.push({university: {...school, programme_directory_count: directory?.programmes.length ?? null,
          scholarship_directory_count: scholarshipDirectories[school.university_id]?.awards.length ?? null},
          programme_contributed_match: Boolean(params.get('degree') || params.get('subject') || !matches(school.name, school.name_zh, school.country)),
          matching_programme_count: programmes.length, matching_programme_offset: programmeOffset,
          matching_programmes: programmes.slice(programmeOffset, programmeOffset + 20)})
      }
    }
    const offset = Number(params.get('offset') || 0), limit = Number(params.get('limit') || 25)
    return {items: items.slice(offset, offset + limit), total: items.length, offset, limit, facets: {degrees: ['master'], subjects: ['Engineering']}}
  }

  async function handle(route) {
    const request = route.request()
    const {pathname, searchParams} = new URL(request.url())
    const path = pathname.slice('/api'.length)
    const method = request.method()
    const payload = request.postDataJSON()
    requests.push({method, path, payload})
    const ok = data => route.fulfill({json: {ok: true, data}})
    const fail = (status, code, message) => route.fulfill({status, json: {ok: false, error: {code, message}}})

    if (method === 'GET') {
      if (failing.has(path)) return fail(503, 'fixture_read_error', '合成读取失败，请重试')
      if (path === '/bootstrap') return ok({csrf: 'synthetic-navigation-token', route: fixtureRoute, mode: 'fixture'})
      if (path === '/gmail') return ok({state:'disconnected',account:null,last_successful_check:null})
      if (path === '/gmail/notifications') return ok([])
      if (/^\/applications\/[a-f0-9-]+\/gmail$/.test(path)) return ok({drafts:[],attempts:[],threads:[],messages:[]})
      if (path === '/settings/ai') return ok({version: 1, route: fixtureRoute, scope: 'new_chats_only', choices: []})
      if (path === '/deadline-notifications') return ok({items: [], unread_count: 0, watched_saved_ids: [...watchedIds], quiet_now: false,
        settings: {timezone: 'UTC', quiet_hours_start: '22:00', quiet_hours_end: '07:00', urgent_override: false}})
      if (path === '/source-bookmarks/counts') return ok({programme:0,scholarship:0})
      if (path === '/source-bookmarks') return ok([])
      if (path === '/funding-comparisons') return ok([])
      if (path === '/funding-comparisons/dates') return ok([])
      if (path === '/catalogue/explore') return ok(explore(searchParams))
      if (path === '/catalogue') return ok(catalogue)
      if (path === '/catalogue/universities') return ok(universities.map(item => ({...item,
        scholarship_directory_count: scholarshipDirectories[item.university_id]?.awards.length ?? null,
        programme_directory_count: programmeDirectories[item.university_id]?.programmes.length ?? null,
      })))
      const scholarshipDirectory = path.match(/^\/catalogue\/universities\/([\da-f-]+)\/scholarship-directory$/)
      if (scholarshipDirectory) return ok(scholarshipDirectories[scholarshipDirectory[1]] ?? {sources: [], awards: [], checked_on: null})
      const programmeDirectory = path.match(/^\/catalogue\/universities\/([\da-f-]+)\/programme-directory$/)
      if (programmeDirectory) return ok(programmeDirectories[programmeDirectory[1]] ?? {sources: [], programmes: []})
      const universityDetail = path.match(/^\/catalogue\/universities\/([\da-f-]+)$/)
      if (universityDetail) return ok({...universities.find(item => item.university_id === universityDetail[1]),
        enrichment: null, enrichment_status: 'not_indexed'})
      if (path === '/saved/universities') return ok([...savedUniversities.values()])
      if (path === '/saved') return ok([...saved.values()])
      if (path === '/funding-preparations') return ok([])
      if (path === '/documents') return ok([])
      if (path === '/writing') return ok({entries: [], total_count: 0, next_offset: null})
      if (path === '/library') return ok({entries: [], total_count: 0})
      if (path === '/profile') return ok(emptyProfile)
      if (path === '/home/journey') return ok([...records.values()].map(journeyRecord))
      if (path === '/applications') return ok([...records.values()].map(record => record.application))
      if (path === '/plan') return ok([...records.values()].map(({application}) => ({
        application_id: application.application_id, version: application.version, target: application.draft.target,
        deadline: null, deadline_needs_review: false, deadline_source_needs_review: false, deadline_source: null,
        next_action: application.draft.next_action, blocker_count: 0,
      })))
      if (path.startsWith('/applications/') && records.has(path.split('/').at(-1))) return ok(records.get(path.split('/').at(-1)))
      if (path === '/chats') return ok(activeJob ? [{...chatSummary, selected_application_id: selectedApplicationId}] : [])
      if (activeJob && path === `/chats/${chatId}`) return ok({...chatSummary, ...researchChat(),
        reservation: false, error_code: null, pending: [], cloud_consent: false, consent_revision: 0,
        messages: [], preparation: null, actions: [],
      })
      if (activeJob && path === `/chats/${chatId}/research-jobs`) return ok(researchJobList(jobs))
      const job = jobs.find(item => path === `/chats/${chatId}/research-jobs/${item.job_id}`)
      if (job) return ok(job)
    }

    const university = universities.find(item => path === `/saved/universities/${item.university_id}`)
    if (university && ['PUT', 'DELETE'].includes(method)) {
      const university_id = university.university_id
      if (failUniversitySaves.has(university_id)) return fail(503, 'fixture_write_error', 'Synthetic save failure')
      if (method === 'PUT') {
        const savedSchool = savedUniversities.get(university_id) ?? {university_id, saved_at: checkedAt}
        savedUniversities.set(university_id, savedSchool)
        return ok({...savedSchool, saved: true})
      }
      savedUniversities.delete(university_id)
      return ok({university_id, saved: false})
    }

    const watchedItem = entries.find(item => path === `/deadline-notifications/watch/${item.opportunity_id}`)
    if (watchedItem && method === 'PATCH') {
      assert(saved.has(watchedItem.opportunity_id))
      if (payload.watch) watchedIds.add(watchedItem.opportunity_id)
      else watchedIds.delete(watchedItem.opportunity_id)
      return ok({items: [], unread_count: 0, watched_saved_ids: [...watchedIds], quiet_now: false,
        settings: {timezone: 'UTC', quiet_hours_start: '22:00', quiet_hours_end: '07:00', urgent_override: false}})
    }
    const item = entries.find(item => path === `/saved/${item.opportunity_id}`)
    if (item && method === 'PUT') {
      assert.equal(payload.expected_revision, 0)
      assert.ok(payload.action_id)
      assert.equal(saved.has(item.opportunity_id), false)
      removals.delete(item.opportunity_id)
      saved.set(item.opportunity_id, snapshot(item))
      return ok(saved.get(item.opportunity_id))
    }
    if (item && method === 'DELETE') {
      assert.equal(searchParams.get('expected_revision'), String(saved.get(item.opportunity_id)?.revision))
      assert.ok(searchParams.get('action_id'))
      const undo_id = randomUUID()
      removals.set(item.opportunity_id, {undo_id, item: structuredClone(saved.get(item.opportunity_id)), watched: watchedIds.has(item.opportunity_id)})
      assert.ok(saved.delete(item.opportunity_id))
      watchedIds.delete(item.opportunity_id)
      return ok({undo_id, undo_expires_at: new Date(Date.now() + 300_000).toISOString()})
    }
    const noteItem = entries.find(item => path === `/saved/${item.opportunity_id}/note`)
    if (noteItem && method === 'PUT') {
      const current = saved.get(noteItem.opportunity_id)
      if (!current || current.revision !== payload.expected_revision) return fail(409, 'saved_conflict', 'Synthetic note conflict')
      Object.assign(current, {note: payload.note, revision: current.revision + 1})
      return ok(current)
    }
    const undoItem = entries.find(item => path === `/saved/${item.opportunity_id}/undo`)
    if (undoItem && method === 'POST') {
      const removal = removals.get(undoItem.opportunity_id)
      if (saved.has(undoItem.opportunity_id) || !removal || removal.undo_id !== payload.undo_id) return fail(409, 'saved_conflict', 'Synthetic Undo conflict')
      const restored = {...removal.item, revision: removal.item.revision + 1}
      saved.set(undoItem.opportunity_id, restored)
      if (removal.watched) watchedIds.add(undoItem.opportunity_id)
      removals.delete(undoItem.opportunity_id)
      return ok(restored)
    }
    if (activeJob && method === 'POST' && path === `/chats/${chatId}/research-jobs/${previewJob.job_id}/save`) {
      const job = jobs.find(item => item.job_id === previewJob.job_id)
      assertResearchSave(payload, job, researchChat())
      const applicationId = previewApplication.application.application_id
      records.set(applicationId, previewApplication)
      for (const item of jobs.filter(item => item.workflow_id === job.workflow_id)) {
        Object.assign(item, {allowed_actions: ['show'], workflow_phase: 'completed',
          current_workflow_revision: job.workflow_revision + 1, result_application_id: applicationId})
      }
      activeWorkflowId = job.workflow_id
      bindingRevision++
      selectedApplicationId = applicationId
      return ok({...job, application_id: applicationId})
    }

    unexpected.push(`${method} ${path}`)
    return fail(404, 'fixture_route_unhandled', '合成路由没有匹配')
  }

  return {handle, saved, savedUniversities, failUniversitySaves, failing, requests, unexpected}
}

function programmeListing(school) {
  const source = {key:'courses',label:'University directory',url:'https://preparation-fixture.example.invalid/directory',
    checked_on:'2026-12-05',coverage:'partial',scope:'Generic directory',audience:'general'}
  const programme = {name:'Synthetic Engineering',level:'master',languages:[],unit:null,url:null,source_key:source.key}
  return {[school.university_id]:{sources:[source],programmes:[programme]}}
}

module.exports = {
  programmeListing,
  award, blockedJob, chatId, checkedAt, degree, firstApplication, fourth, institution,
  otherUniversities, previewApplication, previewJob, retainedPreviewJob, second, secondApplication, third, workspaceFixture,
  assertResearchSave, researchChatProjection, researchJobList, journeyRecord,
}
