const assert = require('node:assert/strict')
const {createHash} = require('node:crypto')
const {readFileSync} = require('node:fs')
const {join} = require('node:path')
const {test} = require('node:test')
const {universityMedia} = require('../lib/university-media.ts')
const attributions = require('../public/universities/attributions.json')
const {profiles} = require('../../src/study_abroad/infrastructure/sources/data/universities.json')

// Match the catalogue's UUIDv5 URL namespace and stable institution keys.
function universityId(key) {
  const namespace = Buffer.from('6ba7b8119dad11d180b400c04fd430c8', 'hex')
  const hash = createHash('sha1').update(namespace).update(`study-abroad-cn:catalogue:university:${key}`).digest()
  hash[6] = (hash[6] & 0x0f) | 0x50
  hash[8] = (hash[8] & 0x3f) | 0x80
  const hex = hash.subarray(0, 16).toString('hex')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

test('all 50 maintained campus IDs resolve the existing images and attribution', () => {
  const keys = ['manchester', ...profiles.map(row => row.key)]
  const aliases = {eth: 'eth-zurich', dublin: 'trinity-dublin'}
  assert.equal(keys.length, 50)
  assert.equal(attributions.length, keys.length)
  assert.deepEqual(Object.keys(universityMedia).sort(), keys.map(universityId).sort())

  for (const attribution of attributions) {
    const media = universityMedia[universityId(aliases[attribution.key] ?? attribution.key)]
    for (const key of ['image', 'imageAlt', 'sourceUrl', 'credit', 'license', 'licenseUrl', 'creatorUrl']) {
      assert.equal(media[key] ?? null, attribution[key] ?? null, `${attribution.key}: ${key}`)
    }
    const asset = readFileSync(join(__dirname, '../public', media.image))
    assert.equal(createHash('sha256').update(asset).digest('hex'), attribution.sha256, attribution.key)
  }
})

test('changing both display labels keeps the campus photo and unknown IDs keep the fallback', () => {
  const campus = {university_id: universityId('manchester'), name: 'The University of Manchester', name_zh: '曼彻斯特大学'}
  const renamed = {...campus, name: 'Updated English label', name_zh: '更新后的中文名称'}
  const original = universityMedia[campus.university_id]
  assert.equal(original.image, '/universities/manchester.jpg')
  assert.strictEqual(universityMedia[renamed.university_id], original)
  assert.equal(universityMedia[campus.name], undefined)
  assert.equal(universityMedia[campus.name_zh], undefined)
  assert.equal(universityMedia['00000000-0000-4000-8000-000000000000'], undefined)
})
