import MiniSearch from 'minisearch'
import type { Eip } from '../types'
import type { Author } from './authors'

export interface SearchHit {
  id: number
  score: number
}

interface SearchDoc {
  id: number
  title: string
  description: string
  authors: string
  idText: string
}

let index: MiniSearch<SearchDoc> | null = null
let knownIds = new Set<number>()

/** Matches bare numbers and forms like "eip-20", "ERC 721", "#100". */
const NUMERIC_QUERY = /^(?:eip|erc)?[-\s#]*(\d+)$/i

/**
 * Builds the module-level full-text index over the dataset.
 * Called once by App after the dataset loads.
 */
export function initSearchIndex(eips: Eip[]): void {
  index = new MiniSearch<SearchDoc>({
    fields: ['title', 'description', 'authors', 'idText'],
    searchOptions: {
      prefix: true,
      fuzzy: 0.15,
      boost: { title: 4, idText: 8, description: 2 },
    },
  })
  index.addAll(
    eips.map((eip) => ({
      id: eip.id,
      title: eip.title,
      description: eip.description,
      authors: eip.authors,
      idText: String(eip.id),
    })),
  )
  knownIds = new Set(eips.map((eip) => eip.id))
}

/** Returns ranked hits for a free-text query. Empty array for empty queries. */
export function searchEips(query: string, limit = 20): SearchHit[] {
  const trimmed = query.trim()
  if (!index || !trimmed) return []

  const hits: SearchHit[] = index
    .search(trimmed)
    .map((result) => ({ id: result.id as number, score: result.score }))

  const numeric = NUMERIC_QUERY.exec(trimmed)
  if (numeric) {
    const id = Number(numeric[1])
    if (knownIds.has(id)) {
      const rest = hits.filter((hit) => hit.id !== id)
      const topScore = hits.length > 0 ? hits[0].score : 0
      return [{ id, score: topScore + 1 }, ...rest].slice(0, limit)
    }
  }
  return hits.slice(0, limit)
}

const AUTHOR_PREFIX_SCORE = 2
const AUTHOR_SUBSTRING_SCORE = 1

/**
 * Ranked contributor matches by case-insensitive prefix/substring on name and
 * handle. A leading "@" restricts matching to handles. Prefix matches beat
 * substring matches; ties break on contribution count, then name.
 */
export function searchAuthors(authors: Author[], query: string, limit = 20): Author[] {
  const trimmed = query.trim().toLowerCase()
  if (!trimmed) return []
  const handlesOnly = trimmed.startsWith('@')
  const needle = handlesOnly ? trimmed.slice(1) : trimmed
  if (!needle) return []

  const scored: { author: Author; score: number }[] = []
  for (const author of authors) {
    let score = 0
    const handle = author.handle?.toLowerCase()
    if (handle) {
      if (handle.startsWith(needle)) score = AUTHOR_PREFIX_SCORE
      else if (handle.includes(needle)) score = AUTHOR_SUBSTRING_SCORE
    }
    if (!handlesOnly && score < AUTHOR_PREFIX_SCORE) {
      const name = author.name.toLowerCase()
      if (name.startsWith(needle)) score = AUTHOR_PREFIX_SCORE
      else if (score === 0 && name.includes(needle)) score = AUTHOR_SUBSTRING_SCORE
    }
    if (score > 0) scored.push({ author, score })
  }
  scored.sort(
    (a, b) =>
      b.score - a.score ||
      b.author.proposalIds.length - a.author.proposalIds.length ||
      a.author.name.localeCompare(b.author.name),
  )
  return scored.slice(0, limit).map((entry) => entry.author)
}
