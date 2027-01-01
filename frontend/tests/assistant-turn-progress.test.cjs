const assert = require('node:assert/strict')
const {test} = require('node:test')
const {render: renderComponent} = require('./component-loader.cjs')
const Progress = require('../components/assistant-turn-progress.tsx').default

const base = {
  current_human_message_id: 'synthetic-turn-id-not-for-display', pending_stage: 'model',
  successful_tool_results: 0, failed_tool_results: 0, unknown_tool_results: 0,
  last_tool: null, final_answer_retained: false,
}

function render(progress, english, running = false) {
  const html = renderComponent(Progress, {progress: {...base, ...progress}, english, running})
  assert.doesNotMatch(html, /synthetic-turn-id-not-for-display|<details[^>]*\bopen\b/)
  const [visible, details] = html.split('</summary>')
  const total = (progress.successful_tool_results || 0) + (progress.failed_tool_results || 0) + (progress.unknown_tool_results || 0)
  if (total) assert.match(visible, english ? /<summary>\d+ retained results?/ : /<summary>已保留 \d+ 条结果/)
  else assert.match(visible, english ? /<summary>Technical details/ : /<summary>技术详情/)
  assert.doesNotMatch(visible, /checkpoint|provider|\bmodel\b|\btool\b|检查点|服务商|工具|<code>/)
  assert.match(details, english ? /cannot confirm whether the provider received/ : /无法确认模型服务商是否收到/)
  return {visible, details}
}

for (const english of [true, false]) {
  const language = english ? 'en' : 'zh-CN'
  const unfinished = english ? /Reply unfinished/ : /回复未完成/
  const caution = english ? /Check records before repeating any action/ : /重复操作前，请先核对记录/
  const noCounts = /results?|\b0\b|结果/i

  for (const pending_stage of ['model', 'tool', 'none', 'unknown']) {
    test(`${language}: empty ${pending_stage} checkpoint shows no result noise and guards unresolved actions`, () => {
      const {visible, details} = render({pending_stage}, english)
      assert.match(visible, unfinished)
      assert.doesNotMatch(visible + details, noCounts)
      assert.match(details, new RegExp(`<code>${pending_stage}</code>`))
      if (pending_stage === 'tool' || pending_stage === 'unknown') {
        assert.match(visible, caution)
      } else {
        assert.doesNotMatch(visible, caution)
        assert.match(visible, english ? /Your saved work is still available/ : /已保存的工作仍可查看/)
      }
    })
  }

  test(`${language}: mixed outcomes have one visible total and separate counts in collapsed details`, () => {
    const {visible, details} = render({
      successful_tool_results: 2, failed_tool_results: 1, unknown_tool_results: 3,
      last_tool: {name: 'catalogue_bookmark', outcome: 'unknown'},
    }, english)
    assert.match(visible, unfinished)
    assert.match(visible, caution)
    assert.match(visible, english ? /6 retained results/ : /已保留 6 条结果/)
    assert.doesNotMatch(visible, /catalogue_bookmark|successful|failed|unconfirmed|成功|失败|未确认/)
    assert.match(details, english ? /2 successful results/ : /成功 2/)
    assert.match(details, english ? /1 failed or cancelled/ : /失败或取消 1/)
    assert.match(details, english ? /3 unconfirmed/ : /未确认 3/)
    assert.match(details, /<code>catalogue_bookmark<\/code>.*<code>unknown<\/code>/)
  })

  test(`${language}: a reply and a successful result do not prove a change or imply an unfinished reply`, () => {
    const {visible, details} = render({successful_tool_results: 1, final_answer_retained: true}, english)
    assert.match(visible, english ? /Reply retained\. This does not confirm changes/ : /已保留回复，不代表更改已生效/)
    assert.match(visible, caution)
    assert.doesNotMatch(visible, unfinished)
    assert.match(visible, english ? /1 retained result\b/ : /已保留 1 条结果/)
    assert.match(details, english ? /1 successful result\b/ : /成功 1/)
    assert.doesNotMatch(details, /failed|unconfirmed|失败|未确认/)
  })

  test(`${language}: failed and unconfirmed results independently warrant checking before repeating`, () => {
    const failed = render({failed_tool_results: 1, last_tool: {name: 'synthetic_action', outcome: 'cancelled'}}, english)
    assert.match(failed.visible, caution)
    assert.match(failed.details, english ? /1 failed or cancelled/ : /失败或取消 1/)
    assert.match(failed.details, /<code>cancelled<\/code>/)
    const uncertain = render({unknown_tool_results: 1, last_tool: {name: null, outcome: 'unknown'}}, english)
    assert.match(uncertain.visible, caution)
    assert.match(uncertain.details, english ? /1 unconfirmed/ : /未确认 1/)
    assert.match(uncertain.details, english ? /name unavailable/ : /名称不可用/)
  })

  test(`${language}: active replies before and after a result show progress, not recovery warnings`, () => {
    for (const successful_tool_results of [0, 1]) {
      const {visible, details} = render({successful_tool_results}, english, true)
      assert.match(visible, english ? /Wren is working on your reply/ : /小渡正在回复/)
      assert.doesNotMatch(visible, unfinished)
      assert.doesNotMatch(visible, caution)
      if (successful_tool_results) assert.match(details, english ? /1 successful result\b/ : /成功 1/)
      else assert.doesNotMatch(visible + details, noCounts)
    }
  })
}
