const chapters = [
  {
    id:'direction', title:'Before you start', category:'Foundations', art:'before',
    description:'Gather the facts you know, separate your goals from your background, and keep evidence close.',
    article:'Build your application on confirmed facts',
    sections:[
      {title:'Start with what you know', text:'In Profile, record your current or previous school, prior subject and education. Keep the subject you have studied separate from the subject you want to study next. You can leave undecided goals open rather than guess.'},
      {title:'Make experience specific', text:'Write down your role, what you contributed, what changed and what evidence supports the result. Use the structured education, tests, languages and experience sections to keep dates, scores and grading scales explicit. Link a supporting document when available. These remain your confirmed records, not independently verified claims.'},
      {title:'Keep documents reusable', text:'Upload an original once in Documents, then confirm which applications it belongs to. Check each institution’s language, certification and file-format requirements. Upload separate versions when those requirements differ.'},
      {title:'Confirm before using', text:'Saving your profile confirms that record. It does not rewrite an existing application. Review the sourced requirements and the information being used before confirming an application.'},
    ],
  },
  {
    id:'programme', title:'Choosing programmes', category:'Shortlisting', art:'programmes',
    description:'Compare official entry requirements, course structure and deadlines before building your shortlist.',
    article:'Read requirements without filling the gaps yourself',
    sections:[
      {title:'Compare like with like', text:'Use Explore to narrow the university directory by destination and degree. Compare the qualification, intake and subject—not just programme names. For a taught degree, inspect modules, project work and placement arrangements. For research, check supervision and funding conditions.'},
      {title:'Read the exact requirements', text:'Open the official source and check academic, subject, language and document requirements individually. A grade requirement does not replace a prerequisite module. Requirements may differ by intake and applicant category; unresolved differences should remain marked for checking.'},
      {title:'Separate the deadlines', text:'Confirm the programme and intake first, then check whether international applicants have a separate deadline. Admission, scholarships and document submission can close on different dates. Check the institution’s timezone as well as the date.'},
      {title:'Turn a shortlist into preparation', text:'Saving a programme keeps it as a candidate. Open the saved programme, start preparation, inspect the sourced preview and confirm the application. That application then has its own checklist, documents and next action.'},
    ],
  },
  {
    id:'writing', title:'Writing statements', category:'Writing', art:'writing',
    description:'Answer the official question with specific evidence, keep your voice, and revise a saved draft.',
    article:'Write to the actual question',
    sections:[
      {title:'Keep the brief beside you', text:'Read the exact statement prompt and official word limit in the application portal. Save the programme or scholarship, exact prompt, word limit and source link in your draft’s Prompt tab. Check the brief against the official source before you use it.'},
      {title:'Use evidence, not a template', text:'Choose experiences that explain why this subject is a sensible next step. Describe your own contribution and result, then connect them to what you want to learn. A possible outline is motivation, relevant evidence, programme connection and next steps; adapt it to the question rather than treating it as a rule.'},
      {title:'Save before checking', text:'Writing saves drafts locally and retains revisions. Save the current text and prompt before a review. Local checks report counts and formatting suggestions. Optional AI review and outlines show the exact inputs and ask for your consent before sending them to the selected provider. Review each proposed edit before using it in the editor, then save your revision.'},
      {title:'Export the right version', text:'Choose a saved version when exporting. Download DOCX, PDF or TXT, use print, or store a supported export in Documents. Unsaved text is not part of that saved-version export. Check the final file against the application portal’s instructions.'},
    ],
  },
  {
    id:'funding', title:'Funding', category:'Funding', art:'funding',
    description:'Check eligibility, coverage and separate award deadlines alongside your admission plan.',
    article:'Plan funding as its own decision',
    sections:[
      {title:'Check what the award covers', text:'In Explore, open Scholarships and read the official award source. Separate tuition support from living costs, travel and other expenses. Check the award period, renewal conditions and currency; a headline amount does not establish total affordability.'},
      {title:'Confirm eligibility', text:'Check degree level, subject, applicant category and any destination or residency restrictions. Some awards are automatic with admission; others require a separate form, nomination or supporting documents. Do not assume that admission makes you eligible.'},
      {title:'Keep award dates separate', text:'An award may close before admission or require an offer first. Record and check the actual award deadline and its dependency on the programme. Keep several possible funding routes rather than treating an unconfirmed award as secured.'},
      {title:'Use your own budget', text:'The optional Profile budget records an amount, currency and period. Use a consistent period when comparing it with official costs. Confirm exchange rates, living-cost assumptions and uncovered expenses separately; the profile does not guarantee a funding outcome.'},
    ],
  },
  {
    id:'after', title:'After you apply', category:'Late stage', art:'after',
    description:'Keep acknowledgements, requests, decisions and your own next action with each application.',
    article:'Keep every application’s next step visible',
    sections:[
      {title:'Record what actually happened', text:'Track each application separately. An applicant-reported submission is different from an institution-confirmed acknowledgement or decision. Keep the portal receipt, message or official record that supports the update.'},
      {title:'Follow up on requests', text:'Check the official portal and institutional messages for missing documents, interview invitations or other requests. Record the next action and deadline for that application. Uploading a file into Lumio does not submit it to the institution.'},
      {title:'Compare conditions before deciding', text:'Read offer conditions, deposit dates, funding terms and any deferral rules from the institution. Payments, declarations, signatures and offer acceptance remain your responsibility; the workspace does not take those actions for you.'},
      {title:'Keep the record current', text:'Open Plan to review the recorded requirement that needs attention. Keep waiting, decisions and outcomes attached to the relevant application rather than treating your whole shortlist as one shared status.'},
    ],
  },
] as const
type ChapterId = typeof chapters[number]['id']
export {chapters}
export type {ChapterId}

export type GuideReading = {read: ChapterId[]; bookmarks: ChapterId[]; lastChapter: ChapterId | null}
type GuideStorage = Pick<Storage, 'getItem' | 'setItem'>
export const guideReadingKey = 'lumio-guide-reading'

export function emptyGuideReading(): GuideReading {
  return {read: [], bookmarks: [], lastChapter: null}
}

function chapterId(value: unknown): value is ChapterId {
  return chapters.some(chapter => chapter.id === value)
}

export function parseGuideReading(raw: string | null): GuideReading {
  try {
    const value: unknown = JSON.parse(raw ?? 'null')
    if (!value || typeof value !== 'object' || Array.isArray(value)) return emptyGuideReading()
    const record = value as Record<string, unknown>
    const ids = (items: unknown): ChapterId[] => Array.isArray(items) ? [...new Set(items.filter(chapterId))] : []
    return {read: ids(record.read), bookmarks: ids(record.bookmarks), lastChapter: chapterId(record.lastChapter) ? record.lastChapter : null}
  } catch {
    return emptyGuideReading()
  }
}

export function loadGuideReading(storage?: GuideStorage): {reading: GuideReading; available: boolean} {
  try {
    return {reading: parseGuideReading((storage ?? window.localStorage).getItem(guideReadingKey)), available: true}
  } catch {
    return {reading: emptyGuideReading(), available: false}
  }
}

export function saveGuideReading(reading: GuideReading, storage?: GuideStorage): boolean {
  try {
    // Whitelist chapter IDs even if the caller carries additional fields.
    const safe = parseGuideReading(JSON.stringify(reading))
    ;(storage ?? window.localStorage).setItem(guideReadingKey, JSON.stringify(safe))
    return true
  } catch {
    return false
  }
}

export function toggleGuideChapter(reading: GuideReading, field: 'read' | 'bookmarks', id: ChapterId): GuideReading {
  const ids = reading[field]
  return {...reading, [field]: ids.includes(id) ? ids.filter(value => value !== id) : [...ids, id]}
}

export function continueGuideChapter(reading: GuideReading): ChapterId | null {
  return reading.lastChapter ?? chapters.find(chapter => !reading.read.includes(chapter.id))?.id ?? null
}

// Index the five current chapters once; searches include their full article text.
const chapterIndex = chapters.map(chapter => {
  const text = [chapter.title, chapter.category, chapter.article, chapter.description, ...chapter.sections.flatMap(section => [section.title, section.text])].join(' ')
  return {id: chapter.id, search: text.toLowerCase(), minutes: estimateGuideReadingMinutes(text)}
})

export function searchGuideChapters(query: string) {
  const terms = query.toLowerCase().trim().split(/\s+/u).filter(Boolean)
  return chapters.filter((_, index) => terms.every(term => chapterIndex[index].search.includes(term)))
}

export function estimateGuideReadingMinutes(text: string): number {
  const trimmed = text.trim()
  return trimmed ? Math.ceil(trimmed.split(/\s+/u).length / 200) : 0
}

export function guideReadingMinutes(id: ChapterId) {
  return chapterIndex.find(chapter => chapter.id === id)!.minutes
}
