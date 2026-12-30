/** The emoji that `:name:` stands for, for the picker of the editors. */
import emojiByName from 'markdown-it-emoji/lib/data/full.mjs'

export interface Emoji {
  readonly name: string
  readonly emoji: string
}

const all: Emoji[] = Object.entries(emojiByName).map(([name, emoji]) => ({ name, emoji }))

/** Emoji whose name holds the words, those that begin with them first. Each one once. */
export const searchEmoji = (query: string, limit = 80): Emoji[] => {
  const needle = query.trim().toLowerCase().replace(/^:|:$/g, '').replace(/\s+/g, '_')
  const seen = new Set<string>()
  // The name itself first, then names that begin with the words, then names that hold them.
  const rank = (name: string): number => (name === needle ? 0 : name.startsWith(needle) ? 1 : 2)
  const found = needle ? all.filter(({ name }) => name.includes(needle)).sort((a, b) => rank(a.name) - rank(b.name)) : all
  const result: Emoji[] = []
  for (const entry of found) {
    if (seen.has(entry.emoji)) continue
    seen.add(entry.emoji)
    result.push(entry)
    if (result.length >= limit) break
  }
  return result
}
