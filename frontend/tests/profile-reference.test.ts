import assert from "node:assert/strict"
import { test } from "node:test"
import { intendedSubjects, priorMajors, schools } from "../lib/profile-reference-data"
import {
  PROFILE_REFERENCE_VERSION,
  findPriorMajor,
  findSchool,
  searchIntendedSubjects,
  searchPriorMajors,
  searchSchools,
  suggestSchoolsFromEducation,
} from "../lib/profile-reference"

test("official names, sourced acronyms and a typo all identify the same university", () => {
  const expected = findSchool("cn-school-10459")
  assert.equal(expected?.label, "郑州大学")
  assert.equal(expected.location, "河南 · 郑州")
  assert.equal(expected.type, "公办本科")
  assert.equal(expected.source.code, "4141010459")

  for (const query of ["郑州大学", "郑大", " ＺＺＵ ", "Zhengzhou　University", "zhengzhou univeristy"]) {
    assert.equal(searchSchools(query)[0]?.id, expected.id, query)
  }
})

test("nearby schools keep their own names, identities and aliases", () => {
  const expected = ["cn-school-10459", "cn-school-10462", "cn-school-10485"]
  for (const prefix of ["郑州", "zhengzhou university"]) {
    assert.deepEqual(searchSchools(prefix).map(({ id }) => id), expected)
  }
  assert.equal(searchSchools("ZZULI")[0]?.id, "cn-school-10462")
  assert.equal(searchSchools("ZUA")[0]?.id, "cn-school-10485")
  const formerName = searchSchools("郑州轻工业学院")[0]
  assert.equal(formerName.id, "cn-school-10462")
  assert.equal(formerName.aliases.find(({ label }) => label === "郑州轻工业学院")?.supersededOn, "2018-11-30")
})

test("a foreign predecessor and successor keep distinct names, dates and official IDs", () => {
  const successor = searchSchools("阿德莱德大学")[0]
  const adelaide = searchSchools("University of Adelaide")[0]
  const southAustralia = searchSchools("University of South Australia")[0]
  assert.equal(successor.source.code, "PRV14404")
  assert.equal(successor.status, "current")
  assert.equal(adelaide.source.code, "PRV12105")
  assert.equal(southAustralia.source.code, "PRV12107")
  for (const predecessor of [adelaide, southAustralia]) {
    assert.equal(predecessor.status, "predecessor")
    assert.equal(predecessor.transitionDate, "2026-01-01")
    assert.equal(predecessor.successorId, successor.id)
  }
})

test("education narrative yields optional candidates without conflating overlapping names", () => {
  const education = "本科毕业于 Zhengzhou University of Light Industry。\n后来在郑州大学继续学习。"
  assert.deepEqual(suggestSchoolsFromEducation(education).map(({ id }) => id), ["cn-school-10462", "cn-school-10459"])
  assert.deepEqual(suggestSchoolsFromEducation("我参加过 ZZULIX 项目。"), [])
  assert.equal(suggestSchoolsFromEducation("我在 ZZU 交换一年。\n其后学习设计。")[0]?.id, "cn-school-10459")
  assert.equal(suggestSchoolsFromEducation("郑大")[0]?.id, "cn-school-10459")
})

test("code-backed prior majors and broad intended subjects use separate lookups", () => {
  for (const query of ["080901", "计算机科学与技术", "计算机与技术", "Computer Science"]) {
    assert.equal(searchPriorMajors(query)[0]?.id, "cn-major-080901", query)
  }
  const major = findPriorMajor("cn-major-080717T")
  assert.equal(major?.source.edition, "2026")
  assert.equal(major.source.code, "080717T")
  assert.equal(searchPriorMajors("人工智能")[0]?.label, major.label)
  assert.equal(searchIntendedSubjects("Artificial Intelligence")[0]?.id, "artificial-intelligence")
  assert.equal(searchIntendedSubjects("计算机")[0]?.label, "计算机科学")
  assert.equal(searchIntendedSubjects("公共卫生")[0]?.label, "医学与健康")
  assert.deepEqual(searchIntendedSubjects("人工智能与当代艺术策展"), [])
})

test("missing entries and invalid queries return no references", () => {
  for (const query of ["郑州市未来实验中学", "Fictional Academy", "ZZQ", "（  ）", "郑".repeat(6_000)]) {
    assert.deepEqual(searchSchools(query), [], query.slice(0, 30))
  }
  assert.deepEqual(searchPriorMajors("080909"), [])
  assert.equal(findSchool("removed-or-truncated-id"), undefined)
  assert.equal(findPriorMajor("removed-or-truncated-id"), undefined)
})

test("each dataset record has a stable unique ID and traceable source where applicable", () => {
  assert.match(PROFILE_REFERENCE_VERSION, /^\d{4}-\d{2}-\d{2}\.\d+$/)
  const all = [...schools, ...priorMajors, ...intendedSubjects]
  assert.equal(new Set(all.map(({ id }) => id)).size, all.length)
  for (const reference of [...schools, ...priorMajors]) {
    assert.ok(reference.source.namespace)
    assert.ok(reference.source.edition)
    assert.equal(new URL(reference.source.url).protocol, "https:")
  }
  for (const school of schools) {
    for (const alias of school.aliases) assert.equal(new URL(alias.sourceUrl).protocol, "https:")
    if (school.successorId) assert.equal(findSchool(school.successorId)?.status, "current")
  }
})

test("project campuses and historical names resolve to the intended reference IDs", () => {
  assert.equal(schools.length, 120)
  for (const [name, id] of [
    ["清华大学", "10003"], ["中国矿业大学", "10290"], ["中国矿业大学（北京）", "11413"],
    ["中国石油大学（华东）", "10425"], ["中国石油大学（北京）", "11414"],
    ["中国地质大学（武汉）", "10491"], ["中国地质大学（北京）", "11415"],
    ["国防科学技术大学", "91002"], ["第二军医大学", "91020"], ["第四军医大学", "91030"],
  ]) {
    assert.equal(searchSchools(name)[0]?.id, "cn-school-" + id)
  }
  for (const school of schools) {
    assert(searchSchools(school.label).some(item => item.id === school.id), school.label)
  }
})
