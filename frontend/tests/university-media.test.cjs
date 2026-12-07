const assert = require('node:assert/strict')
const {createHash} = require('node:crypto')
const {readFileSync} = require('node:fs')
const {join} = require('node:path')
const {test} = require('node:test')
const {universityMedia, universityPhotoCredits} = require('../lib/university-media.ts')
const attributions = require('../public/universities/attributions.json')
const covers = require('../public/universities/gallery/covers.json')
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
  assert.deepEqual(Object.keys(universityMedia).sort(), [...new Set([...Object.keys(covers), ...keys.map(universityId)])].sort())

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

test('expanded covers use exact stable IDs and retain all public attribution context', () => {
  const legacyImages = new Set(attributions.map(credit => credit.image))
  let expanded = 0
  for (const [id, cover] of Object.entries(covers)) {
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    if (!legacyImages.has(universityMedia[id].image)) {
      expanded++
      assert.deepEqual(universityMedia[id], cover, id)
      assert.match(cover.image, /^\/universities\/gallery\/[\w-]+\/[\w.-]+\.(jpg|png)$/)
    }
    assert.equal(universityMedia[cover.university], undefined)
    assert.equal(universityMedia[cover.fileTitle], undefined)
  }
  assert(expanded > 100, 'new institutions receive covers rather than the generic fallback')
  for (const media of Object.values(universityMedia)) {
    const credits = universityPhotoCredits.filter(credit => credit.image === media.image)
    assert.equal(credits.length, 1, media.image)
    for (const field of ['sourceUrl', 'credit', 'license', 'licenseUrl']) assert.equal(credits[0][field], media[field])
    for (const field of ['university', 'fileTitle', 'localEdits']) assert(credits[0][field], `${media.image}: ${field}`)
  }
  assert.equal(new Set(universityPhotoCredits.map(credit => credit.sourceUrl)).size, universityPhotoCredits.length, 'legacy gallery copies must not duplicate credits')
})

test('installed Next SWC and webpack bundle the JSON cover imports without configuration changes', async () => {
  const {mkdtempSync, writeFileSync, rmSync} = require('node:fs')
  const {tmpdir} = require('node:os')
  const {webpack} = require('next/dist/compiled/webpack/webpack')
  const directory = mkdtempSync(join(tmpdir(), 'lumio-cover-bundle-'))
  const loader = join(directory, 'swc-loader.cjs')
  const swc = require.resolve('next/dist/build/swc')
  writeFileSync(loader, `module.exports = function(source) {
    return require(${JSON.stringify(swc)}).transformSync(source, {
      filename: this.resourcePath, jsc: {parser: {syntax: 'typescript'}, target: 'es2022'}, module: {type: 'es6'}
    }).code
  }`)
  const compiler = webpack({
    mode: 'production', target: 'web', entry: join(__dirname, '../lib/university-media.ts'),
    output: {path: directory, filename: 'covers.cjs', library: {type: 'commonjs2'}},
    module: {rules: [{test: /\.ts$/, use: loader}]}, optimization: {minimize: false},
  })
  try {
    await new Promise((resolve, reject) => compiler.run((error, stats) => {
      if (error) reject(error)
      else if (stats.hasErrors()) reject(new Error(stats.toString({all: false, errors: true})))
      else resolve()
    }))
    const built = require(join(directory, 'covers.cjs'))
    assert.deepEqual(built.universityMedia, universityMedia)
    assert.deepEqual(built.universityPhotoCredits, universityPhotoCredits)
  } finally {
    await new Promise((resolve, reject) => compiler.close(error => error ? reject(error) : resolve()))
    rmSync(directory, {recursive: true, force: true})
  }
})
