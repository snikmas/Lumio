const assert=require('node:assert/strict')
const {test}=require('node:test')
const fs=require('node:fs')
const ts=require('typescript')
const React=require('react')
const {renderToStaticMarkup}=require('react-dom/server')
const path=require.resolve('../components/assistant-turn-progress.tsx')
const compiled=ts.transpileModule(fs.readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,jsx:ts.JsxEmit.ReactJSX}}).outputText
const loaded={exports:{}}
new Function('module','exports','require',compiled)(loaded,loaded.exports,require('node:module').createRequire(path))
const Progress=loaded.exports.default
const base={current_human_message_id:'synthetic-turn-id-not-for-display',pending_stage:'model',successful_tool_results:0,failed_tool_results:0,unknown_tool_results:0,last_tool:null,final_answer_retained:false}
const render=(progress,english=true)=>renderToStaticMarkup(React.createElement(Progress,{progress,english}))

for(const pending_stage of ['model','tool','none','unknown'])test(`empty retained request stays uncertain with ${pending_stage} diagnostics optional`,()=>{
  const html=render({...base,pending_stage})
  const main=html.slice(0,html.indexOf('<details>'))
  assert.match(main,/No results are retained/)
  assert.match(main,/Wren did not finish this reply/)
  assert.match(main,/Your saved work is still available/)
  assert.match(main,/Check retained records, then continue/)
  assert.doesNotMatch(main,/checkpoint|provider|\bmodel\b|\btool\b/)
  assert.doesNotMatch(html,/synthetic-turn-id-not-for-display/)
  assert.doesNotMatch(html,/<details[^>]*\bopen\b/)
})

test('mixed current-request outcomes stay separate and raw tool names are not required to understand recovery',()=>{
  const html=render({...base,successful_tool_results:2,failed_tool_results:1,unknown_tool_results:3,last_tool:{name:'catalogue_bookmark',outcome:'unknown'}})
  const main=html.slice(0,html.indexOf('<details>'))
  assert.match(main,/2 successful results/)
  assert.match(main,/1 failed or cancelled/)
  assert.match(main,/3 unconfirmed/)
  assert.doesNotMatch(main,/catalogue_bookmark|checkpoint|provider/)
  assert.match(html.slice(html.indexOf('<details>')),/catalogue_bookmark/)
  assert.match(main,/Do not repeat a save or other action until its result is checked/)
})

test('a retained reply never becomes a claim that an application or other write completed',()=>{
  const main=render({...base,successful_tool_results:1,final_answer_retained:true}).split('<details>')[0]
  assert.match(main,/A reply is retained/)
  assert.match(main,/does not confirm that an application was saved or another change completed/)
  assert.doesNotMatch(main,/No final reply/)
})

test('Chinese recovery preserves uncertain counts and the inspect-before-continuing action',()=>{
  const html=render({...base,successful_tool_results:2,failed_tool_results:1,unknown_tool_results:3,final_answer_retained:true,last_tool:{name:'catalogue_bookmark',outcome:'cancelled'}},false)
  const main=html.split('<details>')[0]
  assert.match(main,/成功 2/)
  assert.match(main,/失败或取消 1/)
  assert.match(main,/未确认 3/)
  assert.match(main,/不能确认申请已保存或其他变更已完成/)
  assert.match(main,/请检查保留记录/)
  assert.match(main,/核对结果前，请勿重复保存或其他操作/)
  assert.doesNotMatch(main,/catalogue_bookmark|model|checkpoint/)
})

test('an active post-tool request shows progress rather than a failed reply or retry warning',()=>{
  const html=renderToStaticMarkup(React.createElement(Progress,{progress:{...base,successful_tool_results:1},english:true,running:true}))
  assert.match(html,/Wren is still working on your reply/)
  assert.doesNotMatch(html,/did not finish|No final reply|Do not repeat a save/)
})
