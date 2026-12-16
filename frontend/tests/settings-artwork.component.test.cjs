const assert = require('node:assert/strict')
const {test} = require('node:test')
const path = require('node:path')
const fs = require('node:fs')
const {chromium} = require('playwright')
const {browserBundle} = require('./component-loader.cjs')
const sourceRoot = path.resolve(__dirname, '..')
const bundle = browserBundle(`
  const React = require('react')
  const {createRoot} = require('react-dom/client')
  const Settings = require('../components/workspace-settings.tsx').default
  function App() {
    const [avatar, selectAvatar] = React.useState('girl-02')
    window.refreshCount = window.refreshCount || 0
    const workspace = {chats: [], connection: {route:'fixture'}, refresh: () => {window.refreshCount++}}
    return React.createElement(Settings, {appearance:{avatar,selectAvatar},workspace,motion:false,
      onMotionChange:()=>{},onResetLayout:()=>{},language:window.testLanguage,section:'agent'})
  }
  createRoot(document.getElementById('root')).render(React.createElement(App))
`, path.join(__dirname, 'settings-artwork-entry.cjs'), {sourceRoot, overrides:{
  [path.join(sourceRoot, 'components/gmail-pilot.tsx')]: 'exports.GmailSettings = () => null',
}})
const selectedSource = '/workspace/art/scout.webp'
const images = [selectedSource, '/avatars/girl-01-v2.webp', '/avatars/boy-01.png', '/avatars/boy-02.webp',
  '/illustrations/campus-autumn-background.webp', ...['lin','eli','noor','finn'].map(name=>'/workspace/art/'+name+'.webp')]

for (const [language, width] of [['en',1440], ['en',320], ['zh-CN',390]]) {
  test(`Settings artwork retries partial failures and preserves focus and selection (${language}, ${width}px)`, async () => {
    const browser = await chromium.launch({headless:true})
    const unavailable = new Set(images)
    const errors = [], requests = []
    try {
      const page = await browser.newPage({viewport:{width,height:1000}, serviceWorkers:'block'})
      page.setDefaultTimeout(5000)
      page.on('pageerror',error=>errors.push(error.message))
      await page.addInitScript(value=>{window.testLanguage=value},language)
      await page.route('**/*',async route=>{
        const url = new URL(route.request().url())
        assert.equal(url.origin,'https://artwork.example.invalid','No external requests are allowed')
        if(url.pathname==='/') return route.fulfill({contentType:'text/html',body:'<!doctype html><div id="root"></div>'})
        if(url.pathname==='/workspace/fonts/fraunces-normal.woff2'){
          assert.equal(route.request().resourceType(),'font')
          return route.fulfill({path:path.join(sourceRoot,'public',url.pathname)})
        }
        requests.push(url.pathname)
        assert.ok(images.includes(url.pathname),`Unexpected request: ${url.pathname}`)
        if(unavailable.has(url.pathname)) return route.abort('connectionrefused')
        return route.fulfill({path:path.join(sourceRoot,'public',url.pathname)})
      })
      await page.goto('https://artwork.example.invalid/')
      const globalCss = fs.readFileSync(path.join(sourceRoot,'app/globals.css'),'utf8').replace(/^@import\s+.*;\s*$/gm,'')
      await page.addStyleTag({content:globalCss+'\n'+bundle.css})
      await page.addScriptTag({content:bundle.script})
      const appearance = page.locator('.settings-appearance')
      const retry = page.getByRole('button',{name:language==='en'?'Retry images':'重试图片',exact:true})
      await retry.waitFor()
      await page.waitForFunction(()=>document.querySelectorAll('.settings-appearance img[data-load-failed]').length===10)
      assert.equal(await appearance.locator('input:checked').inputValue(),'girl-02')

      unavailable.delete(selectedSource)
      await page.locator('.settings-models .settings-title-row button').click()
      await page.waitForFunction(()=>{
        const image=document.querySelector('.studio-character img')
        return image.complete&&image.naturalWidth>0&&!image.hasAttribute('data-load-failed')
      })
      assert.equal(await page.evaluate(()=>window.refreshCount),1)
      assert.equal(await retry.isVisible(),true,'Keep retry available while other images are broken')
      assert.equal(await appearance.locator('img[data-load-failed]').count(),8)

      unavailable.clear()
      await retry.focus()
      await retry.press('Enter')
      await retry.waitFor({state:'hidden'})
      assert.equal(await appearance.locator('img').evaluateAll(images=>images.every(image=>image.complete&&image.naturalWidth>0)),true)
      assert.equal(await appearance.locator('input:checked').evaluate(input=>input.value==='girl-02'&&document.activeElement===input),true)
      assert.equal(await page.evaluate(()=>window.refreshCount),1,'Image retry must not refresh or write workspace records')
      assert.ok(requests.length>=images.length)
      assert.deepEqual(errors,[])
    } finally {await browser.close()}
  })
}
