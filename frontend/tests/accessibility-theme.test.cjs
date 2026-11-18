const assert = require('node:assert/strict')
const {readFileSync} = require('node:fs')
const {basename, dirname, join, resolve} = require('node:path')
const {test} = require('node:test')
const postcss = require('postcss')
const ts = require('typescript')

const layoutPath = join(__dirname, '../app/layout.tsx')
const layout = ts.createSourceFile(layoutPath, readFileSync(layoutPath, 'utf8'), ts.ScriptTarget.Latest)
const stylesheets = []
for (const statement of layout.statements) {
  if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue
  const specifier = statement.moduleSpecifier.text
  if (specifier.startsWith('.') && specifier.endsWith('.css')) {
    const path = resolve(dirname(layoutPath), specifier)
    stylesheets.push({path, css: postcss.parse(readFileSync(path, 'utf8'), {from: path})})
  }
}

const palette = new Map()
for (const {css} of stylesheets) {
  for (const rule of css.nodes) {
    if (rule.type !== 'rule' || rule.selector !== ':root') continue
    rule.walkDecls(/^--/, declaration => palette.set(declaration.prop, declaration.value))
  }
}

function luminance(token) {
  const color = palette.get(token)
  assert.match(color ?? '', /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i, `${token} must specify a solid sRGB hex color`)
  const hex = color.slice(1)
  const channels = hex.length === 3 ? [...hex].map(digit => digit.repeat(2)) : hex.match(/../g)
  const [red, green, blue] = channels.map(channel => {
    const value = Number.parseInt(channel, 16) / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue
}

function requireContrast(foreground, background, minimum) {
  const foregroundLuminance = luminance(foreground)
  const backgroundLuminance = luminance(background)
  const ratio = (Math.max(foregroundLuminance, backgroundLuminance) + 0.05) /
    (Math.min(foregroundLuminance, backgroundLuminance) + 0.05)
  assert.ok(ratio >= minimum,
    `${foreground} (${palette.get(foreground)}) on ${background} (${palette.get(background)}): ` +
    `${ratio.toFixed(3)}:1, expected at least ${minimum}:1`)
}

const surfaces = ['--background', '--card']

test('shared ordinary text colors reach 4.5:1 on the page and cards', () => {
  for (const surface of surfaces) {
    for (const textColor of ['--foreground', '--muted-foreground', '--primary']) {
      requireContrast(textColor, surface, 4.5)
    }
  }
})

test('shared field borders and focus rings reach 3:1 on the page and cards', () => {
  for (const surface of surfaces) {
    requireContrast('--input', surface, 3)
    requireContrast('--ring', surface, 3)
  }
})

test('root layout stylesheets have no remote CSS imports', () => {
  const remoteImport = /^(?:url\(\s*)?['"]?(?:https?:)?\/\//i
  for (const {path, css} of stylesheets) {
    css.walkAtRules(/^import$/i, rule => {
      assert.doesNotMatch(rule.params, remoteImport, `${basename(path)}:${rule.source.start.line} imports a remote resource`)
    })
  }
})
