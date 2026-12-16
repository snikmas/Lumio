// Compile TSX for actual React server rendering without adding a test framework.
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const postcss = require('postcss')
const localCss = require('next/dist/compiled/postcss-modules-local-by-default')
const scopeCss = require('next/dist/compiled/postcss-modules-scope')
const {createHash} = require('node:crypto')
const root = path.resolve(__dirname, '..')
const resolve = Module._resolveFilename
Module._resolveFilename = function (name, ...args) {
  return resolve.call(this, name.startsWith('@/') ? path.join(root, name.slice(2)) : name, ...args)
}
for (const extension of ['.ts', '.tsx']) require.extensions[extension] = (module, filename) => {
  const output = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {fileName: filename, compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
  }})
  module._compile(output.outputText, filename)
}
require.extensions['.css'] = module => {module.exports = new Proxy({}, {get: (_, key) => key === '__esModule' ? false : String(key)})}
const React = require('react')
const {renderToStaticMarkup} = require('react-dom/server')
module.exports = {React, render: (Component, props) => renderToStaticMarkup(React.createElement(Component, props))}

// A tiny CommonJS packer for isolated real-browser component tests. No server,
// new dependency, application build or shared preview is needed.
module.exports.browserBundle = (entry, filename, {sourceRoot = root, overrides = {}} = {}) => {
  const modules = new Map()
  const styles = []
  function pack(file, source) {
    if (modules.has(file)) return
    modules.set(file, '')
    let code
    if (file.endsWith('.css') && !file.endsWith('.module.css')) {
      styles.push(fs.readFileSync(file, 'utf8'))
      code = 'module.exports = {}'
    } else if (file.endsWith('.module.css')) {
      const prefix = 'fixture_' + createHash('sha256').update(path.relative(sourceRoot, file)).digest('hex').slice(0, 8)
      const css = postcss([localCss(), scopeCss({generateScopedName: name => `${prefix}_${name}`})])
        .process(fs.readFileSync(file, 'utf8'), {from: file}).sync().root
      const names = {}
      css.walkRules(':export', rule => {
        rule.walkDecls(declaration => {names[declaration.prop] = declaration.value})
        rule.remove()
      })
      styles.push(css.toString())
      code = 'module.exports = ' + JSON.stringify(names)
    } else if (file.endsWith('.json')) code = 'module.exports = ' + fs.readFileSync(file, 'utf8')
    else {
      code = ts.transpileModule(source ?? overrides[file] ?? fs.readFileSync(file, 'utf8'), {fileName: file, compilerOptions: {
        target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
      }}).outputText
      code = code.replace(/require\(["']([^"']+)["']\)/g, (_, name) => {
        const candidate = name.startsWith('@/') ? path.join(sourceRoot, name.slice(2))
          : name.startsWith('.') ? path.resolve(path.dirname(file), name) : null
        const virtual = candidate && [candidate, candidate + '.ts', candidate + '.tsx'].find(file => Object.hasOwn(overrides, file))
        const dependency = virtual || Module.createRequire(file).resolve(candidate || name)
        pack(dependency)
        return `require(${JSON.stringify(dependency)})`
      })
    }
    modules.set(file, code)
  }
  pack(filename, entry)
  const factories = [...modules].map(([file, code]) => `${JSON.stringify(file)}: function(module, exports, require) {${code}\n}`).join(',\n')
  return {css: styles.join('\n'), script: `(() => {
    const process = {env: {NODE_ENV: 'production'}};
    const modules = {${factories}}, cache = {};
    function require(id) {if (!cache[id]) {const module = cache[id] = {exports: {}}; modules[id](module, module.exports, require)} return cache[id].exports}
    require(${JSON.stringify(filename)});
  })()`}
}
