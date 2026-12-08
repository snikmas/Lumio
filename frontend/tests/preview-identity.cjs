const assert = require('node:assert/strict')
const {createHash} = require('node:crypto')

// Hash executable/style responses, not timestamped development HTML or private API data.
async function previewIdentity(origin, request = fetch) {
  const response = await request(origin + '/')
  assert.ok(response.ok, 'Preview HTML must be reachable')
  const html = await response.text()
  const assets = [...new Set([...html.matchAll(/(?:src|href)="([^"?#]+)(?:[?#][^"]*)?"/g)]
    .map(match => match[1]).filter(path => path.startsWith('/_next/static/') && /\.(?:js|css)$/.test(path)))].sort()
  assert.ok(assets.length, 'Preview must expose Next executable/style assets')
  const hashes = await Promise.all(assets.map(async path => {
    const asset = await request(origin + path)
    assert.ok(asset.ok, 'Preview asset must be reachable: ' + path)
    return [path, createHash('sha256').update(Buffer.from(await asset.arrayBuffer())).digest('hex')]
  }))
  return createHash('sha256').update(JSON.stringify(hashes)).digest('hex')
}

function assertSamePreview(before, after, expected) {
  if (expected) assert.equal(before, expected, 'Served assets do not match the source/build attestation')
  assert.equal(after, before, 'Preview changed during this browser run; discard its acceptance evidence')
}
module.exports = {previewIdentity, assertSamePreview}
