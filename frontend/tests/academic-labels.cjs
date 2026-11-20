const names = require('../../src/study_abroad/domain/academic_names.zh.json')

function chinese(original) {
  return Object.hasOwn(names, original) ? names[original] : original
}

module.exports = {chinese, names}
