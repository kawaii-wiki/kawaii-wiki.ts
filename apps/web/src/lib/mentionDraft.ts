/** Between `[@Name](/_u/id)`, which is stored, and `@Name`, which people see while they write. */
import { commentParts, userMention } from '@kawaii-wiki/core'

/** Chosen names and their accounts. A name stands for one account in one text. */
export type ChosenPeople = ReadonlyMap<string, string>

export interface MentionDraft {
  readonly text: string
  readonly people: ChosenPeople
}

export const draftOf = (body: string): MentionDraft => {
  const people = new Map<string, string>()
  let text = ''
  for (const part of commentParts(body)) {
    if (part.type === 'text') text += part.text
    else if (part.type === 'page') text += `[${part.text}](/${part.path})`
    else {
      const name = part.text.slice(1)
      const known = people.get(name)
      if (known !== undefined && known !== part.id) text += userMention({ id: part.id, name })
      else {
        people.set(name, part.id)
        text += part.text
      }
    }
  }
  return { text, people }
}

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export const bodyOf = ({ text, people }: MentionDraft): string => {
  // Of "Ana" and "Ana Silva", the longer name is looked for first.
  const names = [...people.keys()].sort((a, b) => b.length - a.length)
  if (!names.length) return text
  // Japanese puts no space between a name and what follows, as in `@山田さん`.
  const ended = names.map((name) => `${escaped(name)}${/[A-Za-z0-9_]$/.test(name) ? '(?![A-Za-z0-9_])' : ''}`)
  const pattern = new RegExp(`(?<![A-Za-z0-9_[])@(${ended.join('|')})`, 'gu')
  return text.replace(pattern, (_whole, name: string) => userMention({ id: people.get(name)!, name }))
}

export interface MentionQuery {
  /** Where the `@` is. */
  readonly start: number
  readonly query: string
}

/** What is being typed after an `@` that is not part of an address, up to the caret. */
export const mentionQueryAt = (text: string, caret: number): MentionQuery | null => {
  const match = /(?:^|[^A-Za-z0-9_.+-])@([\p{L}\p{N}][\p{L}\p{N}._'-]*(?: [\p{L}\p{N}._'-]+)?)$/u.exec(text.slice(Math.max(0, caret - 80), caret))
  return match ? { start: caret - match[1]!.length - 1, query: match[1]! } : null
}
