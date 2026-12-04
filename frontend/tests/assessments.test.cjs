const assert=require('node:assert/strict')
const {test}=require('node:test')
const {applyAssessmentSuggestion,applyAssessmentRevision,outlineText}=require('../lib/assessments.ts')
test('AI revisions refuse missing, ambiguous and oversized passages',()=>{
 assert.equal(applyAssessmentSuggestion('same same','same','new'),null)
 assert.equal(applyAssessmentSuggestion('original','missing','new'),null)
 assert.equal(applyAssessmentSuggestion('x','x','a'.repeat(20001)),null)
 assert.equal(applyAssessmentSuggestion('a $& b','$&','$1'),'a $1 b')
})
test('applying a passage preserves surrounding rich text and leaves the source immutable',()=>{
 const saved={text:'Heading\nBefore original after\nLast',rich_text:{schema_version:1,blocks:[{type:'heading1',runs:[{text:'Heading',bold:true}]},{type:'paragraph',runs:[{text:'Before ',italic:true},{text:'original'},{text:' after',bold:true}]},{type:'bullet',runs:[{text:'Last'}]}]}}
 const result=applyAssessmentRevision(saved,'original','replacement')
 assert.equal(result.text,'Heading\nBefore replacement after\nLast')
 assert.deepEqual(result.rich_text.blocks[0],saved.rich_text.blocks[0])
 assert.deepEqual(result.rich_text.blocks[1].runs,[{text:'Before ',italic:true},{text:'replacement'},{text:' after',bold:true}])
 assert.equal(saved.text,'Heading\nBefore original after\nLast')
 const multi=applyAssessmentRevision(saved,'original after\nLast','one\ntwo')
 assert.equal(multi.text,'Heading\nBefore one\ntwo')
 assert.equal(multi.rich_text.blocks.at(-1).type,'bullet')
})
test('outline is plain text with all returned sections',()=>{
 assert.equal(outlineText({outline:[{heading:'Motivation',points:['One','Two']}]}),'Motivation\n• One\n• Two')
})
