const assert = require('node:assert/strict')
const {test} = require('node:test')
const {withReviewFixture} = require('./review-preview.cjs')
const origin = process.env.JINGDONG_NAVIGATION_QA_URL || process.env.JINGDONG_QA_URL

for (const width of [1440,1280,1094,760,390,320]) {
  test(`Home fits and supports keyboard navigation at ${width}px`, {skip:!origin,timeout:45000}, async()=>{
    await withReviewFixture(async(page,{requests})=>{
      const main=page.getByRole('main')
      await main.getByRole('heading',{level:1}).waitFor()
      await page.waitForFunction(()=>performance.getEntriesByType('resource').some(entry=>entry.name.endsWith('/api/home/journey')&&entry.responseEnd>0))
      await page.evaluate(()=>document.fonts.ready)
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
      const action=main.getByRole('button').filter({visible:true}).first()
      await action.focus()
      assert(await action.evaluate(element=>element===document.activeElement))
      await page.keyboard.press('Tab')
      assert(await page.evaluate(()=>document.activeElement!==document.body&&document.activeElement.matches(':focus-visible')))
      if(width===1280){
        const minimize=page.getByRole('button',{name:'Minimize Wren',exact:true})
        if(await minimize.isVisible())await minimize.click()
        const launcher=page.getByRole('button',{name:/Ask Wren|Open Wren|Ask Scout|Ask Lumio|Open assistant|问小渡/i}).first()
        await launcher.click()
        await page.locator('.assistant-docked').waitFor()
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Docked Home must not overflow')
      }
      assert.deepEqual(requests.filter(request=>request.method!=='GET'),[])
    },{width})
  })
}
