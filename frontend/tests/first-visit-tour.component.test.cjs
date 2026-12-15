const assert=require('node:assert/strict')
const {test}=require('node:test')
const path=require('node:path')
const {chromium}=require('playwright')
const {browserBundle}=require('./component-loader.cjs')
const bundle=browserBundle(`
  const React=require('react'),{createRoot}=require('react-dom/client')
  const {QuickTour,useQuickTour}=require('../components/first-visit-tour.tsx')
  function App(){
    const [requested,setRequested]=React.useState(false)
    const tour=useQuickTour(true,requested,()=>setRequested(false))
    return React.createElement('main',{},
    React.createElement('button',{onClick:()=>setRequested(true),'aria-pressed':requested},'Sidebar tour'),
    React.createElement('button',{onClick:tour.replay},'Quick tour'),
    tour.visible&&React.createElement(QuickTour,{key:tour.revision,english:true,onClose:tour.dismiss}),
    React.createElement('button',{onClick:()=>window.started=true},'I have a country in mind'))}
  createRoot(document.getElementById('root')).render(React.createElement(App))
`,path.join(__dirname,'first-visit-tour-entry.cjs'))

for(const width of [390,1440])test(`Quick tour is skippable, replayable and keeps starters available at ${width}`,async()=>{
  const browser=await chromium.launch({headless:true})
  try{
    const page=await browser.newPage({viewport:{width,height:900}})
    const errors=[];page.on('pageerror',error=>errors.push(error.message))
    await page.route('**/*',route=>new URL(route.request().url()).pathname==='/'?route.fulfill({contentType:'text/html',body:'<!doctype html><style>body{margin:16px}.home{container-type:inline-size;container-name:home}</style><div id="root" class="home"></div>'}):route.fulfill({status:204,body:''}))
    async function mount(){await page.goto('https://tour.example.invalid');await page.addStyleTag({content:bundle.css});await page.addScriptTag({content:bundle.script})}
    const tour=page.getByRole('region',{name:'Welcome to Lumio'})
    await mount();await tour.waitFor()
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    await page.getByRole('button',{name:'I have a country in mind',exact:true}).click()
    assert.equal(await page.evaluate(()=>window.started),true)
    await page.getByRole('button',{name:'Next',exact:true}).click()
    const title=page.getByRole('heading',{name:'A next step for each application'})
    assert.ok(await title.evaluate(node=>node===document.activeElement))
    await page.getByRole('button',{name:'Next',exact:true}).click()
    await page.getByText('You can ask Wren',{exact:true}).waitFor()
    await page.getByRole('button',{name:'Get started',exact:true}).click()
    assert.equal(await page.getByRole('region').count(),0)
    await mount();assert.equal(await page.getByRole('region').count(),0)
    await page.getByRole('button',{name:'Quick tour',exact:true}).click();await tour.waitFor()
    await page.getByRole('button',{name:'Skip tour',exact:true}).click()
    assert.equal(await page.evaluate(()=>localStorage.getItem('lumio-quick-tour-dismissed')),'yes')
    await page.getByRole('button',{name:'Sidebar tour'}).click();await tour.waitFor()
    await page.getByRole('button',{name:'Next',exact:true}).click()
    await page.getByRole('heading',{name:'A next step for each application'}).press('Escape')
    assert.equal(await page.getByRole('region').count(),0)
    const replay=page.getByRole('button',{name:'Sidebar tour'})
    await replay.click()
    await tour.waitFor()
    assert.equal(await replay.getAttribute('aria-pressed'),'false')
    assert.deepEqual(errors,[])
  }finally{await browser.close()}
})

test('Quick tour stays usable when browser storage access is denied',async()=>{
  const browser=await chromium.launch({headless:true})
  try{
    const page=await browser.newPage()
    const errors=[];page.on('pageerror',error=>errors.push(error.message))
    await page.addInitScript(()=>{
      for(const name of ['localStorage','sessionStorage'])Object.defineProperty(window,name,{get(){throw new DOMException('Storage denied','SecurityError')}})
    })
    await page.route('**/*',route=>new URL(route.request().url()).pathname==='/'?route.fulfill({contentType:'text/html',body:'<!doctype html><div id="root"></div>'}):route.fulfill({status:204,body:''}))
    await page.goto('https://tour.example.invalid');await page.addStyleTag({content:bundle.css});await page.addScriptTag({content:bundle.script})
    await page.getByRole('heading',{name:'Welcome to Lumio'}).waitFor()
    await page.getByRole('button',{name:'Skip tour',exact:true}).click()
    assert.equal(await page.getByRole('region').count(),0)
    await page.getByRole('button',{name:'Quick tour',exact:true}).click()
    await page.getByRole('heading',{name:'Welcome to Lumio'}).waitFor()
    await page.getByRole('button',{name:'Skip tour',exact:true}).click()
    await page.getByRole('button',{name:'Sidebar tour',exact:true}).click()
    await page.getByRole('heading',{name:'Welcome to Lumio'}).waitFor()
    assert.deepEqual(errors,[])
  }finally{await browser.close()}
})
