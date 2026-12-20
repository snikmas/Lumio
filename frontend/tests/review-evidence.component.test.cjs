const assert = require('node:assert/strict')
const {test} = require('node:test')
const path = require('node:path')
const {chromium} = require('playwright')
const {browserBundle} = require('./component-loader.cjs')
const root = path.resolve(__dirname, '..')
const readers = ['sceptical','balanced','opportunity','fit_story'].map((perspective,index)=>({perspective,takeaway:`Advice ${index}`,
  impression:'Independent opinion', evidence:Array.from({length:6},(_,n)=>({text:`${perspective} observation ${n}`,source_refs:['profile.education']})),
  concerns:[{text:`${perspective} concern`,source_refs:['profile.education']}]}))
const fixture={assessment_id:'synthetic-review',status:'succeeded',stale:false,fixture:true,review_mode:'independent_v1',
  source_versions:{profile:3},created_at:'2026-12-12T00:00:00Z',
  result:{summary:'Four separate opinions',readers,evidence:readers.flatMap(reader=>reader.evidence),
    concerns:readers.flatMap(reader=>reader.concerns),actions:[]}}
const bundle=browserBundle(`
  const React=require('react'),{createRoot}=require('react-dom/client')
  const Review=require('../components/pen-review.tsx').default
  createRoot(document.getElementById('root')).render(React.createElement(Review,{
    onWriting:()=>{},onAsk:excerpt=>{window.sharedExcerpt=excerpt??null}
  }))
`,path.join(root,'tests/review-evidence-entry.cjs'),{overrides:{
  [path.join(root,'components/assessment-panel.tsx')]:`
    const React=require('react')
    exports.AssessmentPanel=function({onSelected}){
      React.useEffect(()=>{window.replaceReview=onSelected;onSelected(window.syntheticReview)},[onSelected]);return null
    }
  `,
}})

test('Review attributes observations independently of reader order and shares only a chosen excerpt',async()=>{
  const browser=await chromium.launch({headless:true})
  try{
    const page=await browser.newPage()
    const errors=[]
    page.on('pageerror',error=>errors.push(error.message))
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url())
      assert.equal(url.origin,'https://review-evidence.invalid')
      if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<html><div id="root"></div></html>'})
      if(url.pathname==='/api/bootstrap')return route.fulfill({json:{ok:true,data:{csrf:'synthetic',route:'fixture',mode:'fixture'}}})
      if(url.pathname==='/api/profile')return route.fulfill({json:{ok:true,data:{version:3,fields:{
        education:'Synthetic',background:'',degree_goal:null,subject_goal:'',destinations:[],intake_goal:'',study_preferences:'',budget:null
      },documents:[]}}})
      return route.fulfill({status:204,body:''})
    })
    await page.goto('https://review-evidence.invalid/')
    await page.evaluate(fixture=>{localStorage.setItem('lumio-language','en');window.syntheticReview=fixture},fixture)
    await page.addStyleTag({content:bundle.css})
    await page.addScriptTag({content:bundle.script})
    await page.getByText('1 of 8 core facts · Original files excluded',{exact:true}).waitFor()
    assert.equal(await page.getByText('Lin · Evidence · AI perspective',{exact:true}).count(),0)
    await page.getByRole('button',{name:'Analysis',exact:true}).click()
    const evidence=page.getByText('ONE OBSERVATION PER READER',{exact:true}).locator('..').locator('ul').first()
    const before=await evidence.locator('li').allTextContents()
    assert.equal(before.length,4)
    for(const name of ['Lin','Eli','Noor','Finn'])assert(before.some(text=>text.startsWith(name+':')))
    assert(before.every(text=>text.endsWith('observation 0')))
    await page.evaluate(()=>{const next=structuredClone(window.syntheticReview);next.result.readers.reverse();window.replaceReview(next)})
    assert.deepEqual(await evidence.locator('li').allTextContents(),before)
    await page.getByRole('button',{name:'Panel',exact:true}).click()
    await page.getByRole('button',{name:'Open Wren · review not shared',exact:true}).click()
    assert.equal(await page.evaluate(()=>window.sharedExcerpt),null)
    await page.getByRole('combobox',{name:'Choose an excerpt to share'}).selectOption('sceptical observation 2')
    await page.getByRole('button',{name:'Ask Wren about selected excerpt',exact:true}).click()
    const shared=await page.evaluate(()=>window.sharedExcerpt)
    assert(shared.includes('synthetic-review; profile v3; Lin (sceptical)'))
    assert(shared.includes('sceptical observation 2'))
    assert(!shared.includes('sceptical observation 1'))
    assert(!shared.includes('balanced observation'))
    assert.deepEqual(errors,[])
  }finally{await browser.close()}
})
