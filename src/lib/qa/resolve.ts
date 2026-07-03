/** Detects proposal and author references inside a free-text question. */

import type { Eip } from '../../types'
import type { Author, AuthorIndex } from '../authors'
import type { QaContext } from '../qa'
import { STOPWORDS } from './text'

const byIdCache = new WeakMap<Eip[], Map<number, Eip>>()

export function eipsById(eips: Eip[]): Map<number, Eip> {
  let map = byIdCache.get(eips)
  if (!map) {
    map = new Map(eips.map((e) => [e.id, e]))
    byIdCache.set(eips, map)
  }
  return map
}

const EXPLICIT_REF = /\b(?:eip|erc)[-\s#]*(\d{1,5})\b/gi
const HASH_REF = /#(\d{1,5})\b/g
const BARE_NUMBER = /\b(\d{1,5})\b/g
const NUMBER_ONLY_QUESTION = /^\s*#?(\d{1,5})\s*\??\s*$/
/** Words that make a bare number likely to be a proposal id. */
const PROPOSAL_CONTEXT =
  /\b(?:propos|eip|erc|depend|requir|status|author|wrote|written|spec|standard|creat|categor|type|compar|difference|versus|vs)\w*/i
/** "in 2022", "since 2015": the number is a year, not a proposal id. */
const YEAR_CONTEXT = /\b(?:in|since|before|after|during|year|from)\s*$/i
/**
 * Bare numbers this small are almost always counts or ordinals in natural
 * questions ("top 5 proposals", "give me 3 examples"), not proposal ids.
 * Explicit forms (EIP-5, #5, a number-only question) still resolve them.
 */
const MIN_BARE_ID = 100
/** "proposal 20", "standard 20": a small bare number directly labelled as an id. */
const ID_LABEL_BEFORE = /\b(?:proposal|standard|number|no\.?|id)\s*$/i

/** Proposals mentioned in the question, in order of first mention. */
export function resolveProposals(question: string, ctx: QaContext): Eip[] {
  const byId = eipsById(ctx.eips)
  const out: Eip[] = []
  const seen = new Set<number>()
  const push = (id: number) => {
    const eip = byId.get(id)
    if (eip && !seen.has(id)) {
      seen.add(id)
      out.push(eip)
    }
  }
  for (const match of question.matchAll(EXPLICIT_REF)) push(Number(match[1]))
  for (const match of question.matchAll(HASH_REF)) push(Number(match[1]))
  const numberOnly = NUMBER_ONLY_QUESTION.exec(question)
  if (numberOnly) push(Number(numberOnly[1]))
  if (PROPOSAL_CONTEXT.test(question)) {
    for (const match of question.matchAll(BARE_NUMBER)) {
      const id = Number(match[1])
      const before = question.slice(0, match.index ?? 0)
      if (id >= 1900 && id <= 2035 && YEAR_CONTEXT.test(before)) continue
      if (id < MIN_BARE_ID && !ID_LABEL_BEFORE.test(before)) continue
      push(id)
    }
  }
  return out
}

interface NameIndexes {
  /** All authors sorted by name length desc, so longer full names claim text first. */
  sorted: Author[]
  /** Name/handle token to the authors carrying it. */
  tokenMap: Map<string, Author[]>
}

const nameIndexCache = new WeakMap<AuthorIndex, NameIndexes>()

function nameIndexes(authorIndex: AuthorIndex): NameIndexes {
  const cached = nameIndexCache.get(authorIndex)
  if (cached) return cached
  const sorted = [...authorIndex.authors].sort((a, b) => b.name.length - a.name.length)
  const tokenMap = new Map<string, Author[]>()
  for (const author of authorIndex.authors) {
    const tokens = new Set(
      author.name
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((t) => t.length >= 4),
    )
    if (author.handle) tokens.add(author.handle.toLowerCase())
    for (const token of tokens) {
      const list = tokenMap.get(token)
      if (list) list.push(author)
      else tokenMap.set(token, [author])
    }
  }
  const value = { sorted, tokenMap }
  nameIndexCache.set(authorIndex, value)
  return value
}

/**
 * A token identifies an author when it is unique, or when every carrier shares
 * the same name (the same person indexed under handle and bare-name keys); in
 * that case the entry with the most contributions wins. Truly ambiguous
 * tokens (different people) resolve to nothing.
 */
function authorForToken(candidates: Author[] | undefined): Author | null {
  if (!candidates || candidates.length === 0) return null
  if (candidates.length === 1) return candidates[0]
  const name = candidates[0].name.toLowerCase()
  if (!candidates.every((a) => a.name.toLowerCase() === name)) return null
  return candidates.reduce((best, a) => (a.proposalIds.length > best.proposalIds.length ? a : best))
}

/** Domain words that look like capitalized names but never identify an author. */
const NAME_TOKEN_EXCLUDE = new Set([
  'final', 'draft', 'review', 'living', 'stagnant', 'withdrawn', 'idea', 'moved',
  'core', 'networking', 'interface', 'meta', 'informational', 'ethereum', 'account',
  'token', 'tokens', 'standard', 'standards', 'proposal', 'proposals', 'contract',
  'contracts', 'network', 'last', 'call', 'abstract', 'summary',
])

/**
 * A lone capitalized token only counts as a person when the surrounding words
 * frame it as one ("by Vitalik", "did Vitalik", "Vitalik wrote"). Without this,
 * capitalized topic words that happen to be someone's name token ("the Storm
 * protocol", "Gavin Wood"-> "wood") hijack whole questions.
 */
const PERSON_BEFORE =
  /\b(?:by|from|of|did|does|do|has|have|had|was|were|is|are|about|author|mr|ms|dr|and)\s*$/i
const PERSON_AFTER =
  /^(?:'s\b|\s*(?:wrote|write|writes|written|authored?|authors?|created?|creates?|proposed?|proposes?|contribut\w*|works?|worked|working|involved|made|designed?|behind)\b)/i

function isBoundaryChar(ch: string): boolean {
  return ch === '' || !/[a-z0-9]/i.test(ch)
}

/** First index of `needle` in `haystack` where both sides sit on word boundaries. */
function indexOfWord(haystack: string, needle: string): number {
  let from = 0
  while (from <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, from)
    if (idx < 0) return -1
    const before = idx === 0 ? '' : haystack[idx - 1]
    const afterIdx = idx + needle.length
    const after = afterIdx >= haystack.length ? '' : haystack[afterIdx]
    if (isBoundaryChar(before) && isBoundaryChar(after)) return idx
    from = idx + 1
  }
  return -1
}

/**
 * Authors mentioned in the question: @handles, full names (longest match wins),
 * and single capitalized tokens that identify exactly one author.
 */
export function resolveAuthors(question: string, ctx: QaContext): Author[] {
  const { authorIndex } = ctx
  const found = new Map<string, Author>()

  for (const match of question.matchAll(/@([A-Za-z0-9_-]+)/g)) {
    const author = authorIndex.byKey.get(`@${match[1].toLowerCase()}`)
    if (author) found.set(author.key, author)
  }

  const { sorted, tokenMap } = nameIndexes(authorIndex)
  const lower = question.toLowerCase()
  const claimed: Array<[number, number]> = []
  for (const author of sorted) {
    const name = author.name.toLowerCase()
    if (name.length < 5 || !name.includes(' ')) continue
    const idx = indexOfWord(lower, name)
    if (idx < 0) continue
    const end = idx + name.length
    if (claimed.some(([s, e]) => idx < e && end > s)) continue
    claimed.push([idx, end])
    found.set(author.key, author)
  }

  for (const match of question.matchAll(/\b[A-Z][a-z]{3,}\b/g)) {
    const start = match.index ?? 0
    const end = start + match[0].length
    if (claimed.some(([s, e]) => start < e && end > s)) continue
    const token = match[0].toLowerCase()
    if (STOPWORDS.has(token) || NAME_TOKEN_EXCLUDE.has(token)) continue
    if (!PERSON_BEFORE.test(question.slice(0, start)) && !PERSON_AFTER.test(question.slice(end))) {
      continue
    }
    const author = authorForToken(tokenMap.get(token))
    if (author) found.set(author.key, author)
  }

  return [...found.values()]
}
