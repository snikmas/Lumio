import test from 'node:test';
import assert from 'node:assert/strict';
import { freshExample, initialWriting } from '../src/study_abroad/clients/web/static/sample.js';
import { STORAGE_KEY, escapeHTML, parseRoute, validExample, readExample, commitExample, writingChanges, filterProgrammes, safeExternalURL } from '../src/study_abroad/clients/web/static/model.js';

function memoryStorage(initial = null) {
  const values = new Map(initial ? [[STORAGE_KEY, initial]] : []);
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
}

test('application deep links preserve identity and reject unknown or malformed destinations', () => {
  assert.deepEqual(parseRoute('#/applications/manchester'), { page: 'applications', id: 'manchester' });
  assert.deepEqual(parseRoute('#/applications/melbourne'), { page: 'applications', id: 'melbourne' });
  assert.equal(parseRoute('').page, 'home');
  for (const hash of ['#/missing', '#/applications/unknown', '#/writing/manchester', '#/applications/manchester/extra', '#/%3Cscript%3E']) {
    assert.equal(parseRoute(hash).page, 'not-found');
  }
});

test('untrusted content cannot break text, attribute, or textarea boundaries', () => {
  const payload = '</textarea><img src=x onerror="alert(1)">\'&';
  const result = escapeHTML(payload);
  for (const unsafe of ['<', '>', '"', "'"]) assert.ok(!result.includes(unsafe));
  assert.ok(result.includes('&lt;/textarea&gt;'));
});

test('source links permit only https with no embedded credentials', () => {
  assert.equal(safeExternalURL('https://www.manchester.ac.uk/'), 'https://www.manchester.ac.uk/');
  for (const url of ['javascript:alert(1)', 'http://example.com', 'data:text/html,hi', '/relative', 'https://user:pass@example.com']) {
    assert.equal(safeExternalURL(url), null);
  }
});

test('initial example loading does not write or read a real workspace', () => {
  const storage = memoryStorage();
  assert.deepEqual(readExample(storage), { data: freshExample(), error: null });
  assert.equal(storage.getItem(STORAGE_KEY), null);
});

test('saved examples survive reload with independent programme identity', () => {
  const storage = memoryStorage();
  const result = commitExample(storage, freshExample(), { savedIds: ['manchester', 'melbourne', 'nus'] });
  assert.equal(result.error, null);
  assert.equal(result.data.revision, 1);
  assert.deepEqual(readExample(storage).data, result.data);
  assert.deepEqual(freshExample().savedIds, ['manchester', 'melbourne']);
});

test('corrupt and unavailable storage are errors, not silently overwritten data', () => {
  const storage = memoryStorage('{corrupt');
  assert.ok(readExample(storage).error);
  assert.ok(commitExample(storage, freshExample(), { writing: 'new' }).error);
  assert.equal(storage.getItem(STORAGE_KEY), '{corrupt');
  const unavailable = { getItem() { throw new Error('denied'); } };
  assert.ok(readExample(unavailable).error);
});

test('failed persistence leaves the last saved version unchanged', () => {
  const current = freshExample();
  const storage = { getItem() { return null; }, setItem() { throw new Error('quota'); } };
  const result = commitExample(storage, current, writingChanges(current, 'unsaved work'));
  assert.ok(result.error);
  assert.equal(result.data, current);
  assert.equal(current.writing, initialWriting);
});

test('stale tab edits are rejected instead of overwriting a newer saved draft', () => {
  const storage = memoryStorage();
  const firstTab = freshExample();
  const secondTab = freshExample();
  const saved = commitExample(storage, firstTab, writingChanges(firstTab, 'first tab work'));
  assert.equal(saved.error, null);
  const stale = commitExample(storage, secondTab, writingChanges(secondTab, 'stale work'));
  assert.ok(stale.error);
  assert.equal(readExample(storage).data.writing, 'first tab work');
});

test('deleted storage cannot be overwritten by a previously loaded revision', () => {
  const current = { ...freshExample(), revision: 2 };
  assert.ok(commitExample(memoryStorage(), current, { writing: 'stale' }).error);
});

test('writing saves retain original and previous versions and skip unchanged text', () => {
  const first = freshExample();
  assert.equal(writingChanges(first, first.writing), null);
  const changes = writingChanges(first, 'new text', new Date('2026-11-14T00:00:00Z'));
  assert.equal(changes.versions[0].text, initialWriting);
  const second = { ...first, ...changes };
  const next = writingChanges(second, 'another edit');
  assert.equal(next.versions[1].text, 'new text');
  assert.equal(second.writing, 'new text');
});

test('version history is bounded and oversized draft writes are rejected', () => {
  let current = freshExample();
  for (let i = 0; i < 25; i++) current = { ...current, ...writingChanges(current, `draft ${i}`) };
  assert.equal(current.versions.length, 20);
  assert.equal(current.versions.at(-1).text, 'draft 23');
  assert.ok(commitExample(memoryStorage(), freshExample(), { writing: 'x'.repeat(20001) }).error);
  assert.equal(validExample({ ...freshExample(), savedIds: ['untrusted'] }), false);
});

test('search, region and saved filters compose and support empty results', () => {
  assert.equal(filterProgrammes('  MANCHESTER  ')[0].id, 'manchester');
  assert.equal(filterProgrammes('墨尔本')[0].id, 'melbourne');
  assert.equal(filterProgrammes('', '新加坡')[0].id, 'nus');
  assert.equal(filterProgrammes('', 'all', true, ['melbourne']).length, 1);
  assert.equal(filterProgrammes('computing', '英国').length, 0);
  assert.equal(filterProgrammes('missing').length, 0);
});
