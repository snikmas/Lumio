const path = require('node:path')
const fs = require('node:fs')
const {createHash} = require('node:crypto')
const {browserBundle} = require('./component-loader.cjs')

// Complete React workspace from this checkout, with every request intercepted.
// This mode proves source/component behavior, never parity with a running Next build.
const bundle = browserBundle(`
  const React = require('react')
  const {createRoot} = require('react-dom/client')
  const Workspace = require('../components/application-workspace.tsx').default
  createRoot(document.getElementById('root')).render(React.createElement(Workspace))
`, path.join(__dirname, 'isolated-workspace-entry.cjs'))
bundle.css = fs.readFileSync(path.join(__dirname, '../app/globals.css'), 'utf8') + '\n' + bundle.css
bundle.css = bundle.css.replace(/^@import\s+.*;\s*$/gm, '')
bundle.identity = createHash('sha256').update(bundle.script).update(bundle.css).digest('hex')
console.info('Isolated component workspace SHA-256:', bundle.identity)
module.exports = bundle
