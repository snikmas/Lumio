const {test}=require('node:test')
const assert=require('node:assert/strict')
const {universityCardFacts,scholarshipBenefit}=require('../lib/catalogue-card-facts.ts')

test('sparse institution directory keeps absent programme and award counts unknown',()=>{
  const result=universityCardFacts({university_id:'school',coverage_status:'institution_directory',award_count:0},[])
  assert.deepEqual(result,{programmeCount:null,awardCount:null,levels:[],subjects:[],directoryOnly:true})
})

test('university facts prefer maintained directory counts and never count another school',()=>{
  const programme=(id,qualification,subject)=>({university_id:id,kind:'programme',target:{qualification},catalogue:{subject}})
  const result=universityCardFacts({university_id:'school',programme_directory_count:51,scholarship_directory_count:4},[
    programme('school','master','Computer Science'),programme('school','master','Computer Science'),
    programme('school','phd','Multiple'),programme('other','bachelor','Law'),
    {university_id:'school',kind:'scholarship'},
  ])
  assert.deepEqual(result,{programmeCount:51,awardCount:4,levels:['master','phd'],subjects:['Computer Science'],directoryOnly:false})
})

test('award amount requires a recorded money value or tuition percentage',()=>{
  assert.equal(scholarshipBenefit(),null)
  assert.equal(scholarshipBenefit({scholarship:{benefits:[{description:'Amount unknown',money:{amount:null,currency:'GBP'}}]}}),null)
  const percent={tuition_percent:'20',period:'academic_year'}
  assert.strictEqual(scholarshipBenefit({scholarship:{benefits:[{description:'Unknown'},percent]}}),percent)
  const amount={money:{amount:'15000',currency:'GBP'},period:'once'}
  assert.strictEqual(scholarshipBenefit({scholarship:{benefits:[amount]}}),amount)
})
