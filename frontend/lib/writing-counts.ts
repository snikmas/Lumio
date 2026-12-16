export function writingCounts(text: string, language: string) {
  const segmenter = new Intl.Segmenter(language, {granularity: 'word'})
  let words = 0
  for (const part of segmenter.segment(text)) if (part.isWordLike) words++
  return {words, characters: Array.from(text).length}
}
