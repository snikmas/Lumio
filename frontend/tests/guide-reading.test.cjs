const assert = require('node:assert/strict')
const {test} = require('node:test')
const {
  chapters, continueGuideChapter, emptyGuideReading, estimateGuideReadingMinutes,
  guideReadingKey, guideReadingMinutes, loadGuideReading, parseGuideReading,
  saveGuideReading, searchGuideChapters, toggleGuideChapter,
} = require('../lib/guide-reading.ts')

test('search finds all five current chapters and full article text, ignoring case and whitespace', () => {
  assert.deepEqual(searchGuideChapters('  '), chapters)
  assert.deepEqual(searchGuideChapters('  PREREQUISITE   module ').map(chapter => chapter.id), ['programme'])
  assert.deepEqual(searchGuideChapters('exchange rates').map(chapter => chapter.id), ['funding'])
  assert.deepEqual(searchGuideChapters('saved-version export').map(chapter => chapter.id), ['writing'])
  assert.deepEqual(searchGuideChapters('institution-confirmed acknowledgement').map(chapter => chapter.id), ['after'])
  assert.deepEqual(searchGuideChapters('grading scale').map(chapter => chapter.id), ['direction'])
  assert.deepEqual(searchGuideChapters('no-such-chapter-or-text'), [])
})

test('malformed browser records cannot introduce unknown chapters or extra data', () => {
  for (const value of [null, '', '{broken', 'null', '[]', '42', '"writing"']) {
    assert.deepEqual(parseGuideReading(value), emptyGuideReading())
  }
  assert.deepEqual(parseGuideReading(JSON.stringify({
    read: ['direction', 'direction', 'removed', null, 1],
    bookmarks: ['funding', {}, 'removed', 'funding'], lastChapter: 'removed', unrelated: 'discard',
  })), {read: ['direction'], bookmarks: ['funding'], lastChapter: null})
  assert.deepEqual(parseGuideReading('{"read":true,"bookmarks":{},"lastChapter":"writing"}'), {
    read: [], bookmarks: [], lastChapter: 'writing',
  })
})

test('read and bookmark changes are explicit, independent and reversible', () => {
  const initial = emptyGuideReading()
  const opened = {...initial, lastChapter: 'programme'}
  assert.deepEqual(opened.read, [])
  const bookmarked = toggleGuideChapter(opened, 'bookmarks', 'programme')
  assert.deepEqual(bookmarked.read, [])
  const read = toggleGuideChapter(bookmarked, 'read', 'programme')
  assert.deepEqual(read.read, ['programme'])
  assert.deepEqual(read.bookmarks, ['programme'])
  const unread = toggleGuideChapter(read, 'read', 'programme')
  assert.deepEqual(unread, bookmarked)
  assert.deepEqual(toggleGuideChapter(unread, 'bookmarks', 'programme'), opened)
  assert.deepEqual(initial, emptyGuideReading())
})

test('continue reading resumes the last chapter without claiming it was read', () => {
  const initial = emptyGuideReading()
  assert.equal(continueGuideChapter(initial), 'direction')
  assert.equal(continueGuideChapter({...initial, read: ['direction']}), 'programme')
  assert.equal(continueGuideChapter({...initial, lastChapter: 'funding'}), 'funding')
  assert.equal(continueGuideChapter({...initial, read: chapters.map(chapter => chapter.id)}), null)
})

test('browser persistence round-trips chapter IDs only, including explicit unread changes', () => {
  const values = new Map()
  const storage = {getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value)}
  const reading = {read: ['direction'], bookmarks: ['writing'], lastChapter: 'programme', privateNote: 'discard'}
  assert.equal(saveGuideReading(reading, storage), true)
  assert.equal(values.size, 1)
  assert.deepEqual(JSON.parse(values.get(guideReadingKey)), {
    read: ['direction'], bookmarks: ['writing'], lastChapter: 'programme',
  })
  const restored = loadGuideReading(storage)
  assert.equal(restored.available, true)
  assert.equal(saveGuideReading(toggleGuideChapter(restored.reading, 'read', 'direction'), storage), true)
  assert.deepEqual(loadGuideReading(storage).reading, {read: [], bookmarks: ['writing'], lastChapter: 'programme'})
})

test('unavailable or full storage leaves controls usable with in-memory progress', () => {
  const storage = {getItem() {throw new Error('blocked')}, setItem() {throw new Error('quota')}}
  assert.deepEqual(loadGuideReading(storage), {reading: emptyGuideReading(), available: false})
  const reading = toggleGuideChapter(emptyGuideReading(), 'read', 'after')
  assert.equal(saveGuideReading(reading, storage), false)
  assert.deepEqual(reading.read, ['after'])
})

test('reading time uses current text at 200 words per minute, not source sample durations', () => {
  assert.equal(estimateGuideReadingMinutes(''), 0)
  assert.equal(estimateGuideReadingMinutes(' \n\t '), 0)
  assert.equal(estimateGuideReadingMinutes('word '.repeat(1)), 1)
  assert.equal(estimateGuideReadingMinutes('word '.repeat(200)), 1)
  assert.equal(estimateGuideReadingMinutes('word\n'.repeat(201)), 2)
  assert.equal(estimateGuideReadingMinutes('word '.repeat(400)), 2)
  for (const chapter of chapters) {
    assert.ok(guideReadingMinutes(chapter.id) > 0)
  }
})
