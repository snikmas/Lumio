const names = require('../../src/study_abroad/domain/academic_names.zh.json')

function bilingual(original) {
  return Object.hasOwn(names, original) ? `${names[original]}（${original}）` : original
}

module.exports = {bilingual, names}
