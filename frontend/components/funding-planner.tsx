'use client'

import {useEffect, useMemo, useRef, useState, type ReactNode} from 'react'
import {reopenComparison} from '@/lib/funding-comparisons'
import {useFundingDraft} from './funding-draft'
import {useLeads} from './funding-leads'
import {countryLabel, degreeLabels, type Opportunity} from '@/lib/catalogue'
import {useProgrammePage} from '@/lib/use-programme-page'
import {universityCards, type UniversityCard} from '@/lib/explore-university-filters'
import type {ExploreScholarship} from '@/lib/explore-catalogue'
import type {ProfileIntent} from '@/lib/profile-intent'
import {budgetMaximum, costResult, moneyText, type Limit} from '@/lib/funding-costs'
import {changeIntake, cityFit, leadKey, refreshLead, reviewedAwardRoute, routeChanged, routeChoices, startLead, suggestions, switchAward,
  type Lead, type Route} from '@/lib/funding-routes'
import {Amount, FundingEditor, SourceHistory, SourceLink, SourceReview, useLeadAwards} from './funding-editor'
import {FundingSummary, leadTitle} from './funding-summary'
import {copy} from './pen-explore-controls'
import styles from './funding-planner.module.css'

type Props = {
  awardRequest?: {item: ExploreScholarship; finish: () => void}
  listVisible?: boolean
  searchParams: string
  subjectFiltered?: boolean
  initialSubject?: string
  degreePicker?: boolean
  cards: UniversityCard[]
  entries: Opportunity[]
  countries: string[]
  degrees: string[]
  today: string | Date
  budget: ProfileIntent['budget']
  busy: boolean
  title?: string
  introduction?: ReactNode
  onExpanded?: (expanded: boolean) => void
}

function matchesSubject(route: Route, subject: string) {
  const computing = ['computer science', '计算机', '计算机科学'].includes(subject)
  return [route.title, route.review?.alternateName].some(raw => {
    const name = raw?.normalize('NFKC').toLowerCase()
    if (!name) return false
    if (subject === 'cs') return /\bcs\b/.test(name)
    return computing ? /\bcomputer science\b|计算机科学/.test(name) : name.includes(subject)
  })
}

function initialBudget(budget: Props['budget'], countries: string[]): Limit {
  const period = budget?.period
  return {amount: budget ? String(budget.amount) : '', minimum: '',
    currency: budget?.currency ?? (countries[0] === 'United Kingdom' ? 'GBP' : 'CNY'),
    period: period === 'month' || period === 'total' ? period : 'year'}
}

function BudgetFields({limit, update}: {limit: Limit; update: (limit: Limit) => void}) {
  const maximum = budgetMaximum(limit)
  return <>
    <strong>{copy('How much can you pay without a scholarship?', '如果没有奖学金，你可以承担多少费用？')}</strong>
    <div className={styles.fields}>
      <label>{copy('Maximum out of pocket', '自付上限')}
        <Amount label={copy('Maximum out of pocket', '自付上限')} value={limit.amount} onChange={amount => update({...limit, amount})}/></label>
      <label>{copy('Lower end, if a range', '预算下限（可选）')}
        <Amount label={copy('Lower end of budget', '预算下限')} value={limit.minimum} onChange={minimum => update({...limit, minimum})}/></label>
      <label>{copy('Budget currency', '预算币种')}
        <input value={limit.currency} maxLength={3} aria-invalid={!/^[A-Z]{3}$/.test(limit.currency)}
          onChange={event => update({...limit, currency: event.target.value.toUpperCase().replace(/[^A-Z]/g, '')})}/></label>
      <label>{copy('Budget period', '预算周期')}
        <select value={limit.period} onChange={event => {
          const period = event.target.value
          if (period === 'year' || period === 'month' || period === 'total') update({...limit, period})
        }}>
          <option value="year">{copy('Per year', '每年')}</option>
          <option value="month">{copy('Per month', '每月')}</option>
          <option value="total">{copy('Whole degree', '全学程')}</option>
        </select>
      </label>
    </div>
    <div className={styles.actions}>
      <button type="button" onClick={() => update({...limit, minimum: '', amount: '0'})}>{copy('I need full funding', '需要全额资助')}</button>
      <button type="button" onClick={() => update({...limit, minimum: '', amount: ''})}>{copy('I don’t know yet', '暂不确定')}</button>
      {maximum !== null && limit.period === 'month' && <span>{moneyText(maximum, limit.currency)} / {copy('12 months', '12 个月')}</span>}
    </div>
    {maximum === null && (limit.amount || limit.minimum) &&
      <p role="alert">{copy('Check the range and currency. Use up to two decimal places.', '请核对范围和币种，金额最多保留两位小数。')}</p>}
  </>
}

function useLeadPage(lead: Lead | undefined, {cards, searchParams, degrees, entries, today}: Pick<Props,
  'cards' | 'searchParams' | 'degrees' | 'entries' | 'today'>) {
  const school = cards.find(card => card.university.university_id === lead?.route.universityId)
  const offset = lead?.programmeOffset ?? 0
  const page = useProgrammePage(searchParams, school?.university.university_id,
    school && school.match.matching_programme_count > offset ? offset : 0)
  const route = page.listing && routeChoices(universityCards([page.listing], entries), entries, degrees, today)
    .find(item => item.id === lead?.route.id)
  const checked = (school?.match.matching_programmes.length ?? 0) + (page.listing?.matching_programmes.length ?? 0)
  const uncheckedPages = Boolean(searchParams && school && !route && school.match.matching_programme_count > checked)
  return {...page, route, uncheckedPages}
}

function ComparisonPanel({listVisible = true, cards, searchParams, entries, countries, degrees, today, budget, busy, session, subjectFiltered, initialSubject = '', degreePicker, awardRequest}: Props & {
  session: ReturnType<typeof useFundingDraft>
}) {
  const {draft, setDraft, target, setTarget} = session
  const state = draft ?? {
    limit: initialBudget(budget, countries), budgetInitialized: Boolean(budget), cities: '', firm: false,
    leads: [], active: 0, school: '', programme: '',
  }
  // A reopen can create a draft before Profile has arrived. An explicit blank
  // is an edit, so never infer the user's intent from an empty amount.
  useEffect(() => {
    if (!budget || !draft || draft.budgetInitialized) return
    setDraft(previous => {
      if (!previous || previous.budgetInitialized) return previous
      const leads = previous.leads.map(lead => lead.awaitingProfileCurrency
        ? {...lead, estimate: {...lead.estimate, currency: budget.currency}, awaitingProfileCurrency: false}
        : lead)
      return {...previous, leads, limit: initialBudget(budget, countries), budgetInitialized: true}
    })
  }, [draft, budget, countries, setDraft])
  const {limit, cities, firm, leads, active, school, programme} = state
  const change = (patch: Partial<typeof state>) => setDraft({...state, ...patch})
  const editor = useRef<HTMLHeadingElement>(null)
  const course = useRef<HTMLHeadingElement>(null)
  const savedPanel = useRef<HTMLDetailsElement>(null)
  const selectedCard = useRef<HTMLHeadingElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const [focus, setFocus] = useState<'course' | 'card' | 'editor' | 'panel' | null>(null)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [awardError, setAwardError] = useState('')
  const pendingAward = awardRequest?.item.id
  const {saved, loaded, writable, message, persist} = useLeads()
  const routes = useMemo(() => routeChoices(cards, entries, degrees, today), [cards, entries, degrees, today])
  const available = firm ? routes.filter(item => cityFit(item, cities) === 0) : routes
  const schools = Array.from(new Map(available.map(item => [item.universityId, item.university])))
  const chosenSchool = available.filter(item => item.universityId === school)
  const candidate = chosenSchool.find(item => item.id === programme)
  const [level, setLevel] = useState('')
  const [field, setField] = useState(initialSubject)
  const [literalCS, setLiteralCS] = useState(false)
  const levels = Array.from(new Set(available.map(route => route.level).filter(Boolean)))
  const selectedLevel = degrees.length === 1 ? degrees[0] : level
  const subject = field.trim().normalize('NFKC').toLowerCase()
  const ambiguous = !subjectFiltered && subject === 'cs' && !literalCS
  const [destination, setDestination] = useState('')
  const matches = available.filter(route => route.level === selectedLevel &&
    (subjectFiltered || (!ambiguous && subject && matchesSubject(route, subject))))
  const destinations = Array.from(new Set(matches.map(route => route.country).filter(Boolean)))
    .sort((a, b) => countryLabel(a).localeCompare(countryLabel(b)))
  const scoped = matches.filter(route => !destination || route.country === destination)
  const supported = scoped.filter(route => route.linked.length || route.supportedTuition)
  const picks = suggestions(supported.length ? supported : scoped, limit, cities, firm, countries, today)
  const alternative = !destination && selectedLevel && (subjectFiltered || subject) && !ambiguous
    ? suggestions(scoped.filter(route => !leads.some(lead=>lead.route.country === route.country)),
      limit, cities, firm, countries, today)[0] : undefined
  const current = leads[active]
  const result = current && costResult(current.estimate, limit, Boolean(current.award))
  const update = (lead: Lead) => change({leads: leads.map((item, index) => index === active
    ? {...lead, awaitingProfileCurrency: item.awaitingProfileCurrency && lead.estimate === item.estimate}
    : item)})
  function add(next: Lead[]) {
    const existing = leads.findIndex(item => leadKey(item) === leadKey(next[0]))
    if (existing >= 0) return edit(existing)
    change({active: leads.length, leads: [...leads, ...next].slice(0, 3)})
    setFocus('card')
  }
  function remove(slot: number) {
    setAwardError('')
    setFocus(leads.length > 1 ? 'card' : 'panel')
    change({leads: leads.filter((_, index) => index !== slot),
      active: active === slot ? 0 : active > slot ? active - 1 : active})
  }
  const makeLead = (route: Route) => startLead(route, limit.currency)
  function edit(index: number, award?: NonNullable<Lead['award']>) {
    const selected = leads[index]
    if (award && !selected.award) {
      change({active:index, leads:leads.map((lead, i) => i === index ? switchAward(lead, award) : lead)})
    } else {
      change({active: index})
    }
    setFocus('editor')
  }
  useEffect(() => {
    if (!focus) return
    const heading = focus === 'panel' ? panel.current?.parentElement?.querySelector('summary')
      : focus === 'course' ? course.current : focus === 'card' ? selectedCard.current : editor.current
    if (!heading) return
    // The university's Back navigation restores the list scroll position before the next paint.
    const frame = requestAnimationFrame(() => {
      heading.focus({preventScroll: true})
      heading.scrollIntoView({block: 'start', behavior: 'instant'})
      setFocus(null)
    })
    return () => cancelAnimationFrame(frame)
  }, [focus])
  useEffect(() => {
    if (pendingAward) setFocus('panel')
  }, [pendingAward])
  useEffect(() => {
    if (!awardRequest) return
    const {item, finish} = awardRequest
    setAwardError('')
    if (busy) return
    const selected = reviewedAwardRoute(available, item)
    if (!selected) {
      setAwardError(copy('Could not match this award to a current programme. Check the campus filters, intake and deadline.',
        '未能匹配该奖项对应的当前项目，请核实校区筛选、入学批次和截止日期。'))
      setFocus('panel')
    } else {
      const lead = makeLead(selected)
      const existing = leads.findIndex(other => leadKey(other) === leadKey(lead))
      if (existing >= 0) {
        change({active: existing})
        setFocus('card')
      } else if (leads.length >= 3) {
        setAwardError(copy('Remove one option, then choose Compare costs again.', '请先移除一个方案，再次点击“比较费用”。'))
        setFocus('panel')
      } else {
        setField(selected.title)
        setDestination(selected.country)
        add([lead])
      }
    }
    finish()
  }, [awardRequest, busy, available, leads])
  useEffect(() => {
    if (!target || !listVisible) return
    if (target === 'saved') {
      if (!loaded) return
      if (!savedPanel.current) return setTarget(null)
      savedPanel.current.open = true
      savedPanel.current.querySelector('summary')?.focus({preventScroll: true})
      savedPanel.current.scrollIntoView({block: 'center'})
    } else if ('comparison' in target) {
      if (leads.length < 3) {
        // Reopen exactly this saved copy without changing any open draft.
        const restored = reopenComparison(target.comparison, limit.currency)
        const awaitingProfileCurrency = !state.budgetInitialized && target.comparison.snapshot.estimate === null
        change({active: leads.length, leads: [...leads, {...restored, awaitingProfileCurrency}]})
        setFocus('card')
      }
    } else {
      const existing = leads.findIndex(lead => lead.route.id === target.route.id)
      if (existing >= 0) {
        change({active: existing, leads: leads.map((lead, index) => index === existing
          ? {...lead, programmeOffset: target.programmeOffset} : lead)})
        setFocus('course')
      } else if (leads.length < 3) {
        add([{...makeLead(target.route), programmeOffset: target.programmeOffset}])
        setFocus('course')
      }
    }
    setTarget(null)
  }, [target, listVisible, loaded, saved, setTarget])
  const first = leads.map(lead => routes.find(route => route.id === lead.route.id))
  const scope = {cards, searchParams, degrees, entries, today}
  const pages = [
    useLeadPage(first[0] ? undefined : leads[0], scope),
    useLeadPage(first[1] ? undefined : leads[1], scope),
    useLeadPage(first[2] ? undefined : leads[2], scope),
  ]
  const live = leads.map((_, index) => {
    const route = first[index] ?? pages[index].route
    return route && (!firm || cityFit(route, cities) === 0) ? route : undefined
  })
  const directories = [
    useLeadAwards(leads[0], live[0], today),
    useLeadAwards(leads[1], live[1], today),
    useLeadAwards(leads[2], live[2], today),
  ]
  const snapshot = live[active]
  const sourceChanges = Boolean(current && ((snapshot && routeChanged(current.route, snapshot)) || directories[active].changed))
  const exclusions = leads.map((lead, index) => {
    const route = live[index]
    const directory = directories[index]
    if (busy || pages[index].loading) return copy('Checking current results', '正在核实搜索结果')
    if (pages[index].error) return copy('Could not check programme', '无法核实项目')
    if (!route && pages[index].uncheckedPages) return copy('Programme not yet verified', '项目暂未核实')
    if (!route) return copy('Outside current results', '不在当前搜索结果中')
    if (routeChanged(lead.route, route)) return copy('Recheck programme changes', '请核实项目变动')
    if (lead.award && directory.loading) return copy('Checking award listings…', '正在查找奖学金…')
    if (lead.award && (directory.error || directory.changed || directory.missing)) return copy('Recheck award terms', '请核实资助条款')
    if (lead.estimateNeedsReview) return copy('Recheck estimates for this intake and source', '请根据入学批次与来源核实估算')
    return ''
  })
  return <div ref={panel} className={styles.panel}>
    {awardRequest && busy && <p role="status">{copy('Checking the programme and award…', '正在核对项目和奖项…')}</p>}
    {awardError && <p role="alert">{awardError} <button type="button" onClick={() => setAwardError('')}>{copy('Dismiss', '关闭')}</button></p>}
    {current && <h3 ref={course} tabIndex={-1}>{current.route.university} · {leadTitle(current)}</h3>}
    <BudgetFields limit={limit} update={limit => change({limit, budgetInitialized: true})}/>
    {draft && <div className={styles.actions}>
      <span>{copy('Draft kept while you navigate. Save each lead before reloading.', '切换页面时保留草稿。刷新前请分别保存线索。')}</span>
      {confirmDiscard ? <>
        <button type="button" onClick={() => {setDraft(null); setConfirmDiscard(false)}}>
          {copy('Discard unsaved changes', '放弃未保存的更改')}
        </button>
        <button type="button" onClick={() => setConfirmDiscard(false)}>{copy('Keep editing', '继续编辑')}</button>
      </> : <button type="button" onClick={() => setConfirmDiscard(true)}>{copy('Reset comparison', '重置比较')}</button>}
    </div>}
    <div className={styles.fields}>
      <label>{copy('Preferred cities, separated by commas', '偏好城市（按目录名称填写，用逗号分隔）')}
        <input placeholder={copy('Shanghai, Shenzhen', 'Shanghai，Shenzhen')} value={cities} onChange={event => change({cities: event.target.value})}/></label>
      <label className={styles.check}><input type="checkbox" checked={firm} onChange={event => change({firm: event.target.checked})}/>
        {copy('Require a matching campus', '仅限校区名称匹配')}</label>
    </div>
    <details><summary>{copy('Comparison scope and campus matching', '比较范围与校区匹配')}</summary><p>{copy('Destination and degree follow the filters on this page. Menus show the first 20 matches per university plus indexed programmes. Add other matches from the university page. A required campus must match its recorded name.', '目的地与学位使用本页筛选。菜单显示各校前 20 条匹配及已索引项目，其他项目可从大学页面添加。必选校区须与已记录名称匹配。')}</p></details>
    {!busy && !available.length && !live.some(Boolean) && <p className={styles.warning}>{copy('No listings available to compare here. Check campus names or change a preference to see other leads.', '暂无可比较的项目。请核对校区名称或调整偏好。')}</p>}
    {leads.length < 3 && <>
      {!leads.length && <>
        <div className={styles.fields}>
          {!degreePicker && degrees.length !== 1 && <label>{copy('Degree to compare', '对比学位')}
            <select value={level} onChange={event=>setLevel(event.target.value)}>
              <option value="">{copy('Choose a degree', '选择学位')}</option>
              {levels.map(value=><option key={value} value={value}>{degreeLabels[value] || value}</option>)}
            </select>
          </label>}
          {!subjectFiltered && <label>{copy('Subject or programme name', '专业或项目名称')}
            <input value={field} maxLength={120} onChange={event=>{setField(event.target.value); setLiteralCS(false)}}/>
          </label>}
        </div>
        {ambiguous && <div className={styles.actions}>
          <span>{copy('Do you mean Computer Science?', '你想找的是计算机科学吗？')}</span>
          <button type="button" onClick={() => setField(copy('Computer Science', '计算机科学'))}>{copy('Computer Science', '计算机科学')}</button>
          <button type="button" onClick={() => setLiteralCS(true)}>{copy('Search for “CS” as a word', '只查找独立的“CS”')}</button>
        </div>}
        {!ambiguous && selectedLevel && (subjectFiltered || subject) && !busy && <div className={styles.actions}>
          {(destinations.length > 1 || destination) && <label>{copy('Study destination', '留学目的地')}
            <select value={destination} onChange={event => setDestination(event.target.value)}>
              <option value="">{copy('All destinations', '全部目的地')}</option>
              {destination && !destinations.includes(destination) && <option disabled value={destination}>{countryLabel(destination)}</option>}
              {destinations.map(country => <option value={country} key={country}>{countryLabel(country)}</option>)}
            </select>
          </label>}
          {picks.some(route => route.review && route.country === 'China') && <p>
            {copy('These Chinese universities list international admissions. Check citizenship requirements before counting on funding.',
              '中国高校的这些项目面向国际学生，请先核实国籍要求，再考虑资助。')}
          </p>}
          {picks.length ? <>
            <button className={styles.primary} type="button" onClick={() => add(picks.map(makeLead))}>
              {supported.length ? copy('Compare matching routes', '对比匹配方案') : copy('Compare research leads', '对比待核实线索')}
            </button>
            <span>{supported.length
              ? copy('These programmes have a tuition source or a linked award. Verify all costs and eligibility.', '这些项目有学费来源或关联奖项。请核实全部费用和资格。')
              : copy('No verified tuition or linked award here. Different universities are shown first. Check official tuition before deciding.', '缺少已核实的学费或关联奖项。优先展示不同学校的项目，请先核实官方学费。')}</span>
          </> : <p role="status">{copy('No matching programme in the loaded listings. Search by subject in Explore or choose a route below.', '已加载的列表中暂无匹配项目。可在探索页搜索专业，或在下方自行选择。')}</p>}
        </div>}
      </>}
      {leads.length > 0 && !busy && alternative && <div className={styles.actions}>
        <button type="button" onClick={()=>add([makeLead(alternative)])}>
          {copy('Compare another destination', '比较其他留学目的地')} · {countryLabel(alternative.country)} · {alternative.university}
        </button>
        <span>{copy('Check tuition, language and award eligibility at the source.', '请在官网核实学费、授课语言和奖学金资格。')}</span>
      </div>}
      <details><summary>{copy('Choose a route yourself', '自行选择方案')}</summary><div className={styles.fields}>
        <label>{copy('University to compare', '选择大学')}
          <select value={chosenSchool.length ? school : ''} disabled={busy} onChange={event => change({school: event.target.value, programme: ''})}>
            <option value="">{copy('Choose university', '选择大学')}</option>
            {schools.map(([id, name]) => <option value={id} key={id}>{name}</option>)}
          </select></label>
        <label>{copy('Programme and degree', '项目与学位')}
          <select value={candidate?.id || ''} disabled={busy || !chosenSchool.length} onChange={event => change({programme: event.target.value})}>
            <option value="">{copy('Choose programme', '选择项目')}</option>
            {chosenSchool.map(item => <option key={item.id} value={item.id}>
              {[item.title, degreeLabels[item.level] || item.level, item.campus, item.intake].filter(Boolean).join(' · ')}
            </option>)}
          </select></label>
        <button type="button" disabled={!candidate || busy} onClick={() => candidate && add([makeLead(candidate)])}>{copy('Add to comparison', '加入比较')}</button>
      </div></details>
    </>}
    {leads.length === 3 && <p>{copy('Three options selected. Remove one to add or reopen another.', '已选三个选项。请先移除一个，再添加或重新打开其他线索。')}</p>}
    {saved.length > 0 && <details ref={savedPanel}><summary>{copy('Saved leads on this device', '此设备上的线索')} · {saved.length}</summary>
      {saved.map(item => <div key={leadKey(item)} className={styles.saved}>
        <span>{item.route.university} · {leadTitle(item)} · {item.award?.title || copy('No award', '无奖项')}</span>
        <button type="button" disabled={leads.length >= 3 && !leads.some(lead => leadKey(lead) === leadKey(item))}
          onClick={() => {add([item]); setFocus('card')}}>{copy('Reopen', '重新打开')}</button>
        <button type="button" onClick={() => persist(item, true)}>{copy('Forget', '删除线索')}</button>
      </div>)}
    </details>}
    {current && <>
      {pages.map((page, index) => page.error && <button key={index} type="button" onClick={() => void page.load()}>
        {copy('Retry programme check', '重新核实项目')} · {leads[index].route.title}
      </button>)}
      {!busy && pages.some(page => page.uncheckedPages && !page.error && !page.loading) &&
        <p className={styles.warning}>{copy(
          'A programme may have moved to another page. Search for the subject in Universities. Open the matching university and choose Compare funding beside your programme. Your edits will stay.',
          '项目可能已移至其他页。请在大学页搜索专业，打开匹配的大学，在目标项目旁选择“比较资助”。已编辑的内容会保留。'
        )}</p>}
      <FundingSummary leads={leads} listings={live} directories={directories} exclusions={exclusions} limit={limit} today={today} active={active} select={edit} remove={remove}
        selectedCard={selectedCard} changeNote={note => update({...current, note})}/>
      <div className={styles.editor} key={active}>
        <h3 ref={editor} tabIndex={-1}>{current.route.university} · {current.route.review
          ? copy(current.route.title, current.route.review.alternateName) : current.route.title}</h3>
        {snapshot && routeChanged(current.route, snapshot) && <p className={styles.warning}>
          {copy('The current programme record differs. Check tuition, conditions and dates before using the saved estimate.', '当前项目记录已有变化，请核实费用、条件和日期。')}</p>}
        {snapshot && routeChanged(current.route, snapshot) && <SourceReview before={current.route} current={snapshot}
          accept={() => update(refreshLead(current, snapshot, current.award))}/>}
        {!snapshot && !busy && !pages[active].loading && <p className={styles.warning}>
          {current.award ? copy('We couldn’t verify this programme or award in the current results. Check both saved sources for your degree and intake.',
            '当前结果无法核实这个项目和奖项。请查看两份已保存的来源，核对学位和入学批次。')
            : copy('We couldn’t verify this programme in the current results. Check the saved source for your degree and intake.',
              '当前结果无法核实这个项目。请查看已保存的来源，核对学位和入学批次。')}
          {' '}<SourceLink name={copy('Programme source', '项目来源')} {...current.route}/>
        </p>}
        {current.estimateNeedsReview && <p className={styles.warning}>
          {copy('Your estimates were preserved. Review costs, coverage and timing for this intake against the current sources.', '个人估算已保留。请对照当前来源核实该批次的费用、资助范围与时间。')}{' '}
          <button type="button" onClick={() => update({...current, estimateNeedsReview: false})}>
            {copy('I checked my estimates and timing', '已核实估算与时间')}
          </button>
        </p>}
        <SourceHistory lead={current}/>
        {!current.route.intake && <label>{copy('Planned intake, unverified', '计划入学批次，未核实')}
          <input maxLength={80} placeholder={copy('e.g. September 2027', '如 2027 年 9 月')} value={current.intake}
            onChange={event => update(changeIntake(current, event.target.value))}/></label>}
        <FundingEditor lead={current} result={result} directory={directories[active]} update={update}
          fees={!exclusions[active] ? snapshot?.fees : undefined}/>
        <button type="button" onClick={() => setFocus('card')}>{copy('Back to comparison and save options', '返回比较和保存选项')}</button>
        <p>{copy('Saving keeps this option, sources, estimates and note in this browser. Anyone using it can see them. Your budget stays out of the saved lead. No application starts.', '仅在此浏览器保存选项、来源、估算和备注。使用此浏览器的人都可查看。不会保存预算或启动申请。')}</p>
        <button type="button" className={styles.primary} disabled={!writable || Boolean(result.invalid.length)}
          onClick={() => persist(current, false)}>{sourceChanges ? copy('Save edits with previous sources', '保留此前来源并保存编辑') : saved.some(item => leadKey(item) === leadKey(current))
            ? copy('Update saved lead', '更新线索') : copy('Save lead on this device', '在此设备保存线索')}</button>
      </div>
    </>}
    {message && <p role="status">{message}</p>}
  </div>
}

export function FundingPlanner(props: Props) {
  const session = useFundingDraft()
  const {expanded, setExpanded, target} = session
  const requested = Boolean(target || props.awardRequest)
  const visible = expanded || requested
  useEffect(() => {if (requested) setExpanded(true)}, [requested, setExpanded])
  useEffect(() => {props.onExpanded?.(visible)}, [visible, props.onExpanded])
  return <details className={styles.planner} open={visible} onToggle={event => {
    if (!event.currentTarget.open) props.awardRequest?.finish()
    setExpanded(event.currentTarget.open)
  }}>
    <summary>
      <span>{!visible && session.draft?.leads.length ? copy('Resume comparison', '继续对比') : props.title || copy('Compare funding', '比较资助')}</span>
      <span>{copy('Check what you would pay with and without a scholarship', '比较获得与未获得奖学金的自付费用')}</span>
    </summary>
    {visible && <>{props.introduction}<ComparisonPanel {...props} session={session}/></>}
  </details>
}
