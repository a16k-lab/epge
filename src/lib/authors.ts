import type { Eip } from '../types'

export interface AuthorRef {
  /** Stable identity: "@handle" lowercased when available, otherwise the lowercased name. */
  key: string
  name: string
  handle: string | null
}

export interface Author extends AuthorRef {
  proposalIds: number[]
}

export interface AuthorIndex {
  /** Sorted by contribution count (desc), then name. */
  authors: Author[]
  byKey: Map<string, Author>
  /** Parsed author list per proposal id, in frontmatter order. */
  refsByEip: Map<number, AuthorRef[]>
}

/** Parses one frontmatter author list, e.g. "Jane Doe (@jdoe) <jane@x.io>, John Roe". */
export function parseAuthorRefs(authors: string): AuthorRef[] {
  const refs: AuthorRef[] = []
  const seen = new Set<string>()
  for (const part of authors.split(',')) {
    const raw = part.trim()
    if (!raw) continue
    const handle = /\(@([A-Za-z0-9_-]+)\)/.exec(raw)?.[1] ?? null
    const name = raw
      .replace(/\(@[^)]*\)/g, '')
      .replace(/<[^>]*>/g, '')
      .replace(/["']/g, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (!name && !handle) continue
    const key = handle ? `@${handle.toLowerCase()}` : name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    refs.push({ key, name: name || `@${handle}`, handle })
  }
  return refs
}

export function buildAuthorIndex(eips: Eip[]): AuthorIndex {
  const byKey = new Map<string, Author>()
  const refsByEip = new Map<number, AuthorRef[]>()
  for (const eip of eips) {
    const refs = parseAuthorRefs(eip.authors)
    refsByEip.set(eip.id, refs)
    for (const ref of refs) {
      const existing = byKey.get(ref.key)
      if (existing) {
        existing.proposalIds.push(eip.id)
        if (ref.name.length > existing.name.length) existing.name = ref.name
        if (!existing.handle && ref.handle) existing.handle = ref.handle
      } else {
        byKey.set(ref.key, { ...ref, proposalIds: [eip.id] })
      }
    }
  }
  for (const author of byKey.values()) {
    author.proposalIds.sort((a, b) => a - b)
  }
  const authors = [...byKey.values()].sort(
    (a, b) => b.proposalIds.length - a.proposalIds.length || a.name.localeCompare(b.name),
  )
  return { authors, byKey, refsByEip }
}
