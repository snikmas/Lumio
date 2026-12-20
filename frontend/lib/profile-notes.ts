const DEGREE = /\b(BSc|B\.Sc|BA|B\.A|BEng|B\.Eng|BBA|LLB|MSc|M\.Sc|MA|M\.A|MBA|MEng|M\.Eng|PhD|EdD)\b/i
const GRADE = /(first class(?: honours)?|second class upper|second class lower|upper second|lower second|2:1|2:2|first division|distinction|merit)/i
const SPAN = /\b((?:19|20)\d{2})\s*[–—-]\s*((?:19|20)\d{2}|present|now)\b/i
const INSTITUTION = /\b((?:University|College|Institute|Polytechnic|Academy) of [A-Z][\w'-]+|[A-Z][\w'&.-]*(?:\s+[A-Z][\w'&.-]*)*\s+(?:University|College|Institute|Polytechnic|Academy))\b/

/** Reads what the free-text notes already state. It extracts, never invents: no match, no row. */
export function notesFacts(education: string, background: string) {
  const all = `${education}\n${background}`
  const match = DEGREE.exec(education)
  const degree = match?.[1] ?? DEGREE.exec(background)?.[1] ?? null
  const field = match ? education.slice(match.index + match[0].length)
    .split(/[,.;，。\n]|\b(?:in\s+)?(?:19|20)\d{2}\b|\bC?GPA\b|\d+\s*\//i, 1)[0]
    .replace(/\s*\d+$/, '').trim() || null : null
  const cgpa = /\bC?GPA[ \t]*:?[ \t]*(\d+(?:[.,]\d+)?[ \t]*\/[ \t]*\d+(?:[.,]\d+)?)/i.exec(all)?.[1]
    ?? /^\s*(\d+(?:[.,]\d+)?\s*\/\s*\d+(?:[.,]\d+)?)\s*$/.exec(background)?.[1] ?? null
  const grade = GRADE.exec(all)?.[1] ?? null
  const span = SPAN.exec(education)?.[0] ?? null
  const institution = INSTITUTION.exec(education)?.[1] ?? null
  return {degree, field, cgpa, grade, span, institution}
}
