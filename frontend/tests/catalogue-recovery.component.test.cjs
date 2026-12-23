const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const {chromium} = require('playwright')
const {browserBundle} = require('./component-loader.cjs')

const languages = ['english','chinese','french','german','japanese','italian','swedish','finnish','dutch','spanish','portuguese']
const labels = ['English','Chinese','French','German','Japanese','Italian','Swedish','Finnish','Dutch','Spanish','Portuguese']
const bundle = browserBundle(`
  const React=require('react')
  const {createRoot}=require('react-dom/client')
  const {PenUniversities}=require('../components/pen-universities.tsx')
  const {CatalogueCoverageNotice}=require('../components/catalogue-coverage-notice.tsx')
  const root=createRoot(document.getElementById('root'))
  function Demo({languages}) {
    const [view, setView]=React.useState({degree:'',country:'',subject:'',language:'',query:'',intake:'',limit:24})
    const [damaged, setDamaged]=React.useState(true)
    window.selection=view.language
    return React.createElement(React.Fragment,null,
      React.createElement(CatalogueCoverageNotice,{coverage:{complete:!damaged,unavailable_sources:damaged?[{university_id:'test',university_name:'Synthetic University',directory:'programmes'}]:[]},loading:false,retry:()=>setDamaged(false)}),
      React.createElement(PenUniversities,{matches:[],searchParams:'',total:0,entries:[],view,
        update:patch=>setView(value=>({...value,...patch})),countries:[],facets:{degrees:[],subjects:[],languages},
        onOpenUniversity(){},renderBookmark(){return null},onRetry(){},loading:false,error:false,intent:null,
        pagination:{offset:0,limit:24,go(){}}}))
  }
  window.mount=languages=>root.render(React.createElement(Demo,{languages}))
`,path.join(__dirname,'catalogue-recovery-entry.cjs'))

test('all recorded languages support independent multi-selection and directory recovery stays actionable', {timeout:30000},async()=>{
  const browser=await chromium.launch({headless:true})
  try {
    const page=await browser.newPage({viewport:{width:390,height:844}})
    const errors=[]
    page.on('pageerror',error=>errors.push(error.message))
    await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<html lang="en"><body><div id="root"></div></body></html>'}))
    await page.goto('https://synthetic.example.invalid/')
    await page.addStyleTag({content:bundle.css})
    await page.addScriptTag({content:bundle.script})
    await page.evaluate(languages=>window.mount(languages),languages)
    await page.getByText('Synthetic University · Programme directory',{exact:true}).waitFor()
    await page.getByRole('button',{name:'Retry unavailable directories'}).click()
    assert.equal(await page.getByRole('status').filter({hasText:'Partial catalogue results'}).count(),0)
    await page.getByRole('button',{name:'Filters',exact:true}).click()
    await page.getByText('Teaching language',{exact:true}).click()
    const find=page.getByRole('searchbox',{name:'Search teaching language options'})
    await find.fill('Japan')
    assert.equal(await page.getByRole('checkbox',{name:'Chinese'}).count(),0)
    await page.getByRole('checkbox',{name:'Japanese'}).waitFor()
    await find.fill('')
    for(let index=0;index<labels.length;index++) {
      const option=page.getByRole('checkbox',{name:labels[index],exact:true})
      await option.click()
      assert.equal(await option.isChecked(),true)
      assert.deepEqual(await page.evaluate(()=>window.selection.split(',')),languages.slice(0,index+1))
    }
    await page.getByRole('checkbox',{name:'Chinese',exact:true}).click()
    assert.equal(await page.getByRole('checkbox',{name:'Japanese',exact:true}).isChecked(),true)
    await page.evaluate(()=>{document.documentElement.lang='zh-CN';window.mount(['german','japanese','portuguese'])})
    await page.getByRole('checkbox',{name:'德语',exact:true}).waitFor()
    await page.getByRole('checkbox',{name:'日语',exact:true}).waitFor()
    await page.getByRole('checkbox',{name:'葡萄牙语',exact:true}).waitFor()
    assert.deepEqual(errors,[])
  } finally {await browser.close()}
})
