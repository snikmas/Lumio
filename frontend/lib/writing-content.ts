import type * as responses from './response-schemas'
export type WritingRun = responses.ResponseOf<typeof responses.WritingRunSchema>
export type WritingBlock = responses.ResponseOf<typeof responses.WritingBlockSchema>
export type WritingContent = responses.ResponseOf<typeof responses.WritingContentSchema>
export type WritingSnapshot = {text: string; rich_text: WritingContent}
export type SavedWritingContent = {text: string; rich_text?: WritingContent | null}

export function writingContent(saved: SavedWritingContent): WritingContent {
  if (saved.rich_text) return saved.rich_text
  return {schema_version: 1, blocks: saved.text.split('\n').map(text => ({type: 'paragraph', runs: text ? [{text}] : []}))}
}

export function sameWriting(left: WritingSnapshot, right: SavedWritingContent): boolean {
  if (left.text !== right.text) return false
  if (left.rich_text === right.rich_text) return true
  const blocks = writingContent(right).blocks
  function compact(source: WritingRun[]) {
    const runs: WritingRun[] = []
    for (const run of source) appendRun(runs, run.text, run.bold, run.italic)
    return runs
  }
  return left.rich_text.blocks.length === blocks.length && left.rich_text.blocks.every((block, index) => {
    if (block.type !== blocks[index].type) return false
    const runs = compact(blocks[index].runs)
    const current = compact(block.runs)
    return current.length === runs.length && current.every((run, runIndex) =>
      run.text === runs[runIndex].text && run.bold === runs[runIndex].bold && run.italic === runs[runIndex].italic)
  })
}

const blockTypes: Readonly<Record<string, WritingBlock['type']>> = {
  P: 'paragraph', DIV: 'paragraph', H1: 'heading1', H2: 'heading2',
  H3: 'heading2', H4: 'heading2', H5: 'heading2', H6: 'heading2',
  BLOCKQUOTE: 'paragraph', PRE: 'paragraph',
}
const ignoredTags = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT', 'IFRAME', 'OBJECT', 'EMBED', 'SVG', 'MATH'])
const sectionTags = new Set(['ARTICLE', 'SECTION', 'MAIN', 'HEADER', 'FOOTER', 'ASIDE', 'BODY', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TD', 'TH'])
const isList = (type: WritingBlock['type']) => type === 'bullet' || type === 'ordered'

function appendRun(runs: WritingRun[], text: string, bold = false, italic = false) {
  if (!text) return
  const previous = runs.at(-1)
  if (previous && Boolean(previous.bold) === bold && Boolean(previous.italic) === italic) previous.text += text
  else runs.push({text, ...(bold ? {bold: true} : {}), ...(italic ? {italic: true} : {})})
}

function marksFor(node: HTMLElement, bold: boolean, italic: boolean) {
  const weight = node.style.fontWeight
  const emphasis = node.style.fontStyle
  return {
    bold: weight ? weight === 'bold' || weight === 'bolder' || Number(weight) >= 600
      : bold || node.tagName === 'B' || node.tagName === 'STRONG',
    italic: emphasis ? emphasis === 'italic' || emphasis.startsWith('oblique')
      : italic || node.tagName === 'I' || node.tagName === 'EM',
  }
}

function collectBlocks(root: ParentNode, clipboard: boolean): WritingContent {
  const blocks: WritingBlock[] = []
  type Marks = ReturnType<typeof marksFor>

  function visit(container: ParentNode, type: WritingBlock['type'], marks: Marks, preserveEmpty: boolean) {
    const first = blocks.length
    let runs: WritingRun[] = []
    function flush() {
      if (runs.length) blocks.push({type, runs})
      runs = []
    }
    function walk(parent: ParentNode, active: Marks, blockEnd: boolean) {
      const nodes = [...parent.childNodes]
      for (const [index, node] of nodes.entries()) {
        if (node.nodeType === Node.TEXT_NODE) {
          const text = node.textContent ?? ''
          if (!clipboard || preserveEmpty || text.trim() || runs.length) appendRun(runs, text, active.bold, active.italic)
          continue
        }
        if (!(node instanceof HTMLElement) || ignoredTags.has(node.tagName)) continue
        const tag = node.tagName
        const atEnd = blockEnd && index === nodes.length - 1
        if (tag === 'BR') {
          // Native editing inserts an unmarked trailing break to keep empty lines editable.
          if (clipboard || !atEnd || node.hasAttribute('data-writing-break')) appendRun(runs, '\n', active.bold, active.italic)
          continue
        }
        const next = marksFor(node, active.bold, active.italic)
        if (tag === 'UL' || tag === 'OL') {
          flush()
          visit(node, tag === 'UL' ? 'bullet' : 'ordered', next, false)
        } else if (tag === 'LI') {
          flush()
          visit(node, isList(type) ? type : 'bullet', next, true)
        } else if (blockTypes[tag] || sectionTags.has(tag)) {
          flush()
          const childType = blockTypes[tag] ?? type
          visit(node, isList(type) && childType === 'paragraph' ? type : childType, next, Boolean(blockTypes[tag]))
        } else {
          // Chromium can leave a pasted list inside a heading or its inline styles.
          walk(node, next, atEnd)
        }
      }
    }
    walk(container, marks, true)
    flush()
    if (preserveEmpty && blocks.length === first) blocks.push({type, runs: []})
  }
  visit(root, 'paragraph', {bold: false, italic: false}, false)
  return {schema_version: 1, blocks: blocks.length ? blocks : [{type: 'paragraph', runs: []}]}
}

export function readWritingEditor(root: HTMLElement): WritingSnapshot {
  const rich_text = collectBlocks(root, false)
  const text = rich_text.blocks.map(({runs}) => runs.map(run => run.text).join('')).join('\n')
  return {text, rich_text}
}

function renderRuns(target: HTMLElement, runs: WritingRun[], editable: boolean) {
  const doc = target.ownerDocument
  for (const {text, bold, italic} of runs) {
    let inline = target
    if (bold) inline = inline.appendChild(doc.createElement('strong'))
    if (italic) inline = inline.appendChild(doc.createElement('em'))
    for (const [index, line] of text.split('\n').entries()) {
      if (index) {
        const lineBreak = inline.appendChild(doc.createElement('br'))
        if (editable) lineBreak.dataset.writingBreak = ''
      }
      inline.append(doc.createTextNode(line))
    }
  }
  if (editable && (!runs.length || runs.at(-1)?.text.endsWith('\n'))) target.append(doc.createElement('br'))
}

export function renderWriting(target: HTMLElement, content: WritingContent, editable = false) {
  const doc = target.ownerDocument
  target.replaceChildren()
  for (const {type, runs} of content.blocks) {
    let block: HTMLElement
    if (isList(type)) {
      const tag = type === 'bullet' ? 'ul' : 'ol'
      const previous = target.lastElementChild
      const list = previous?.localName === tag ? previous : target.appendChild(doc.createElement(tag))
      block = list.appendChild(doc.createElement('li'))
    } else {
      const tag = type === 'heading1' ? 'h1' : type === 'heading2' ? 'h2' : 'p'
      block = target.appendChild(doc.createElement(tag))
    }
    renderRuns(block, runs, editable)
  }
}

export function pastedWritingHtml(clipboard: DataTransfer): string {
  const source = clipboard.getData('text/html')
  const plain = clipboard.getData('text/plain').replace(/\r\n?/g, '\n')
  const container = document.createElement('div')
  if (source) {
    // The template is inert. Only our recreated elements and text enter the editor.
    const template = document.createElement('template')
    template.innerHTML = source
    const content = collectBlocks(template.content, true)
    const single = content.blocks[0]
    if (content.blocks.length === 1 && single.type === 'paragraph' && single.runs.length) {
      renderRuns(container, single.runs, true)
      return container.innerHTML
    }
    if (content.blocks.some(block => block.runs.length)) {
      renderWriting(container, content, true)
      return container.innerHTML
    }
  }
  if (!plain) return ''
  if (plain.includes('\n')) renderWriting(container, writingContent({text: plain}), true)
  else renderRuns(container, [{text: plain}], true)
  return container.innerHTML
}
