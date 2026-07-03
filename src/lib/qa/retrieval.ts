/** Spec-text retrieval: candidate selection, BM25 chunk ranking, sentence extraction. */

import type { Eip } from '../../types'
import { loadSpec } from '../data'
import { searchEips } from '../search'
import type { QaAnswer, QaContext } from '../qa'
import {
  designation,
  escapeMd,
  inlineRef,
  joinAnd,
  metaLine,
  proposalBullet,
  typePhrase,
} from './format'
import { eipsById } from './resolve'
import { chunkSpec, contentTerms, splitSentences, tokenize, type SpecChunk } from './text'

const PRIME_SECTION = /^(?:abstract|simple summary|summary|motivation|specification|overview|rationale)\b/i
const LEAD_SECTION = /^(?:abstract|simple summary|summary)$/i
const MAX_CHUNKS_PER_SPEC = 150

interface ChunkDoc {
  chunk: SpecChunk
  length: number
  positions: Map<string, number[]>
  titleTokens: Set<string>
}

const docCache = new Map<number, Promise<ChunkDoc[]>>()

async function buildDocs(eipId: number): Promise<ChunkDoc[]> {
  const markdown = await loadSpec(eipId)
  return chunkSpec(eipId, markdown)
    .slice(0, MAX_CHUNKS_PER_SPEC)
    .map((chunk) => {
      const tokens = tokenize(chunk.text)
      const positions = new Map<string, number[]>()
      tokens.forEach((token, i) => {
        const list = positions.get(token)
        if (list) list.push(i)
        else positions.set(token, [i])
      })
      return { chunk, length: tokens.length, positions, titleTokens: new Set(tokenize(chunk.section)) }
    })
}

/**
 * Fetches and tokenizes one spec into scoreable chunk documents. Caches the
 * in-flight promise (not the resolved value) so overlapping calls share one
 * fetch-and-tokenize pass.
 */
function docsFor(eipId: number): Promise<ChunkDoc[]> {
  let promise = docCache.get(eipId)
  if (!promise) {
    promise = buildDocs(eipId).catch((err: unknown) => {
      docCache.delete(eipId)
      throw err
    })
    docCache.set(eipId, promise)
  }
  return promise
}

interface RankedChunk {
  chunk: SpecChunk
  score: number
  matched: Set<string>
}

function minGap(a: number[], b: number[]): number {
  let i = 0
  let j = 0
  let best = Number.POSITIVE_INFINITY
  while (i < a.length && j < b.length) {
    best = Math.min(best, Math.abs(a[i] - b[j]))
    if (a[i] < b[j]) i += 1
    else j += 1
  }
  return best
}

/** BM25 with section-title and prime-section boosts plus a term-proximity bonus. */
function rankChunks(queryTokens: string[], docs: ChunkDoc[]): RankedChunk[] {
  if (docs.length === 0 || queryTokens.length === 0) return []
  const uniqueTerms = [...new Set(queryTokens)]
  const n = docs.length
  const avgLength = docs.reduce((sum, d) => sum + d.length, 0) / n || 1
  const idf = new Map<string, number>()
  for (const term of uniqueTerms) {
    const df = docs.reduce((sum, d) => sum + (d.positions.has(term) ? 1 : 0), 0)
    // The pool was selected BY the query, so query terms are over-represented
    // in it; the floor keeps a term that saturates the candidates (e.g. "gas"
    // across all-gas-related specs) from zeroing out and triggering the
    // weak-answer fallback.
    idf.set(term, Math.max(0.5, Math.log(1 + (n - df + 0.5) / (df + 0.5))))
  }
  const K1 = 1.2
  const B = 0.4
  const ranked = docs.map((doc) => {
    let score = 0
    const matched = new Set<string>()
    for (const term of uniqueTerms) {
      const termIdf = idf.get(term) ?? 0
      const positions = doc.positions.get(term)
      if (positions) {
        matched.add(term)
        const tf = positions.length
        score += (termIdf * (tf * (K1 + 1))) / (tf + K1 * (1 - B + (B * doc.length) / avgLength))
      }
      if (doc.titleTokens.has(term)) {
        matched.add(term)
        score += termIdf * 0.8
      }
    }
    for (let i = 0; i + 1 < queryTokens.length; i += 1) {
      const a = doc.positions.get(queryTokens[i])
      const b = doc.positions.get(queryTokens[i + 1])
      if (a && b && queryTokens[i] !== queryTokens[i + 1] && minGap(a, b) <= 8) score += 0.35
    }
    if (PRIME_SECTION.test(doc.chunk.section)) score *= 1.2
    return { chunk: doc.chunk, score, matched }
  })
  return ranked.sort((a, b) => b.score - a.score)
}

/** Top chunks with a per-proposal cap so one spec cannot crowd out the rest. */
function pickTop(ranked: RankedChunk[], limit: number, perProposal: number): RankedChunk[] {
  const out: RankedChunk[] = []
  const counts = new Map<number, number>()
  for (const rc of ranked) {
    if (rc.score <= 0 || rc.matched.size === 0) continue
    const count = counts.get(rc.chunk.eipId) ?? 0
    if (count >= perProposal) continue
    counts.set(rc.chunk.eipId, count + 1)
    out.push(rc)
    if (out.length >= limit) break
  }
  return out
}

/** Best 2-3 sentences of a chunk by query overlap and position, in original order. */
function pickSentences(text: string, queryTokens: string[], max: number): string[] {
  const querySet = new Set(queryTokens)
  const scored = splitSentences(text)
    .map((sentence, index) => {
      const terms = new Set(tokenize(sentence))
      let overlap = 0
      for (const term of querySet) if (terms.has(term)) overlap += 1
      let score = overlap + (index === 0 ? 0.8 : index === 1 ? 0.3 : 0)
      if (sentence.length < 25) score -= 0.6
      if (sentence.length > 380) score -= 0.5
      return { sentence: sentence.trim(), index, score }
    })
    .filter((s) => s.score > 0)
  scored.sort((a, b) => b.score - a.score)
  return scored
    .slice(0, max)
    .sort((a, b) => a.index - b.index)
    .map((s) => s.sentence)
}

/** Last-resort candidates when the search index returns nothing: token overlap. */
function overlapCandidates(question: string, eips: Eip[]): Eip[] {
  const terms = new Set(contentTerms(question))
  if (terms.size === 0) return []
  const scored = eips
    .map((eip) => {
      const titleTerms = new Set(tokenize(eip.title))
      const descTerms = new Set(tokenize(eip.description))
      let score = 0
      for (const term of terms) {
        if (titleTerms.has(term)) score += 2
        if (descTerms.has(term)) score += 1
      }
      return { eip, score }
    })
    .filter((s) => s.score > 0)
  scored.sort((a, b) => b.score - a.score)
  return scored.slice(0, 8).map((s) => s.eip)
}

function candidateEips(question: string, pinned: Eip[], ctx: QaContext): Eip[] {
  const byId = eipsById(ctx.eips)
  const out: Eip[] = []
  const seen = new Set<number>()
  const add = (eip: Eip | undefined) => {
    if (eip && !seen.has(eip.id)) {
      seen.add(eip.id)
      out.push(eip)
    }
  }
  for (const eip of pinned) add(eip)
  for (const hit of searchEips(question, 12)) add(byId.get(hit.id))
  if (out.length === 0) for (const eip of overlapCandidates(question, ctx.eips)) add(eip)
  return out.slice(0, 12)
}

function fallbackAnswer(candidates: Eip[]): QaAnswer {
  const top = candidates.slice(0, 5)
  const lines = [
    'I could not find a direct answer in the specs.',
    top.length > 0 ? 'The closest proposals to your question are:' : '',
    top
      .map(
        (eip) =>
          `${proposalBullet(eip)}${eip.description ? ` : ${escapeMd(eip.description)}` : ''}`,
      )
      .join('\n'),
    'Try naming a specific proposal (for example "What is EIP-4844?") or using more specific terms.',
  ].filter(Boolean)
  return { markdown: lines.join('\n\n'), citations: top.map((e) => e.id), authorKeys: [] }
}

function sourceNote(sections: string[], hasCode: boolean, hasTable: boolean): string {
  const extras: string[] = []
  if (hasCode) extras.push('code')
  if (hasTable) extras.push('tables')
  const extraNote = extras.length > 0 ? `; the spec also defines this in ${joinAnd(extras)} there` : ''
  const noun = sections.length > 1 ? 'sections' : 'section'
  return `*(from the ${joinAnd(sections.map(escapeMd))} ${noun} of the spec${extraNote})*`
}

/** The RAG path: retrieve spec chunks, extract sentences, compose a cited answer. */
export async function conceptualAnswer(
  question: string,
  pinned: Eip[],
  ctx: QaContext,
): Promise<QaAnswer> {
  const byId = eipsById(ctx.eips)
  const candidates = candidateEips(question, pinned, ctx)
  if (candidates.length === 0) {
    return {
      markdown:
        'I could not match your question to any proposal in the dataset. Try naming a proposal (EIP-1559, ERC-20, ...) or an author.',
      citations: [],
      authorKeys: [],
    }
  }

  const toFetch = candidates.slice(0, 8)
  const settled = await Promise.allSettled(toFetch.map((eip) => docsFor(eip.id)))
  const docs: ChunkDoc[] = []
  for (const result of settled) {
    if (result.status === 'fulfilled') docs.push(...result.value)
  }

  const queryTokens = tokenize(question)
  const query = new Set(contentTerms(question))
  const pinnedIds = new Set(pinned.map((e) => e.id))
  const ranked = rankChunks(queryTokens, docs)
  if (pinnedIds.size > 0) {
    // Proposals the question names explicitly outrank incidental matches.
    for (const rc of ranked) if (pinnedIds.has(rc.chunk.eipId)) rc.score *= 1.3
    ranked.sort((a, b) => b.score - a.score)
  }
  const selected = pickTop(ranked, 6, 2)

  const best = selected.length > 0 ? selected[0] : null
  const matchedContent = best ? [...best.matched].filter((t) => query.has(t)).length : 0
  const weak =
    !best ||
    best.score < 1.0 ||
    (query.size > 0 && matchedContent === 0) ||
    (query.size >= 3 && matchedContent < 2)
  if (weak) return fallbackAnswer(candidates)

  const byProposal = new Map<number, RankedChunk[]>()
  for (const rc of selected) {
    const list = byProposal.get(rc.chunk.eipId)
    if (list) list.push(rc)
    else byProposal.set(rc.chunk.eipId, [rc])
  }
  const citedIds = [
    ...pinned.map((e) => e.id).filter((id) => byProposal.has(id)),
    ...[...byProposal.keys()].filter((id) => !pinnedIds.has(id)),
  ].slice(0, 3)
  const citedEips = citedIds
    .map((id) => byId.get(id))
    .filter((e): e is Eip => e !== undefined)

  const lines: string[] = []
  if (citedEips.length === 1) {
    const e = citedEips[0]
    lines.push(
      `**${designation(e)}** (${escapeMd(e.title)}, ${e.status}) is the most relevant proposal here.`,
    )
  } else {
    lines.push(
      `${joinAnd(citedEips.map((e) => `**${designation(e)}** (${escapeMd(e.title)})`))} are the most relevant proposals here.`,
    )
  }

  for (const eip of citedEips) {
    lines.push(`### ${designation(eip)}: ${escapeMd(eip.title)}`)
    lines.push(metaLine(eip))
    const sections: string[] = []
    let hasCode = false
    let hasTable = false
    for (const rc of byProposal.get(eip.id) ?? []) {
      const sentences = pickSentences(rc.chunk.text, queryTokens, 3)
      if (sentences.length === 0) continue
      lines.push(sentences.join(' '))
      if (!sections.includes(rc.chunk.section)) sections.push(rc.chunk.section)
      hasCode = hasCode || rc.chunk.hasCode
      hasTable = hasTable || rc.chunk.hasTable
    }
    if (sections.length > 0) lines.push(sourceNote(sections, hasCode, hasTable))
  }

  const related = candidates.filter((e) => !citedIds.includes(e.id)).slice(0, 4)
  if (related.length > 0) {
    lines.push(
      `**Related:** ${related.map((e) => `${designation(e)} (${escapeMd(e.title)})`).join(', ')}.`,
    )
  }

  return { markdown: lines.join('\n\n'), citations: citedEips.map((e) => e.id), authorKeys: [] }
}

async function chunksFor(eipId: number): Promise<SpecChunk[]> {
  return (await docsFor(eipId)).map((doc) => doc.chunk)
}

interface LeadText {
  text: string
  section: string
}

function normalizeForCompare(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
}

/** Drops sentences that merely repeat the dataset description word for word. */
function withoutDescriptionEcho(text: string, description: string): string {
  if (!description) return text
  const normalizedDescription = normalizeForCompare(description)
  return splitSentences(text)
    .filter((sentence) => {
      const normalized = normalizeForCompare(sentence)
      return normalized.length > 0 && !normalizedDescription.includes(normalized)
    })
    .join(' ')
}

function findAbstractChunk(chunks: SpecChunk[]): SpecChunk | undefined {
  return (
    chunks.find((c) => /^abstract$/i.test(c.section)) ??
    chunks.find((c) => LEAD_SECTION.test(c.section))
  )
}

/** Opening prose of a spec: Abstract-like section first, then Motivation. */
async function leadFor(eip: Eip, sentences: number): Promise<LeadText | null> {
  try {
    const chunks = await chunksFor(eip.id)
    const pick =
      findAbstractChunk(chunks) ??
      chunks.find((c) => /^motivation$/i.test(c.section)) ??
      (chunks.length > 0 ? chunks[0] : null)
    if (!pick) return null
    const text = withoutDescriptionEcho(
      splitSentences(pick.text).slice(0, sentences).join(' '),
      eip.description,
    )
    return text ? { text, section: pick.section } : null
  } catch {
    return null
  }
}

/** "What is X?": metadata plus the spec's own Abstract and Motivation. */
export async function summaryAnswer(eip: Eip, ctx: QaContext): Promise<QaAnswer> {
  const byId = eipsById(ctx.eips)
  const citations = [eip.id]
  const lines: string[] = [
    `**${designation(eip)}** (${escapeMd(eip.title)}) is ${typePhrase(eip)} with status **${eip.status}**, created ${eip.created}.`,
  ]
  if (eip.description) lines.push(escapeMd(eip.description))

  const used: string[] = []
  try {
    const chunks = await chunksFor(eip.id)
    const abstract = findAbstractChunk(chunks)
    const motivation = chunks.find((c) => /^motivation$/i.test(c.section))
    if (abstract) {
      const text = withoutDescriptionEcho(
        splitSentences(abstract.text).slice(0, 4).join(' '),
        eip.description,
      )
      if (text) {
        lines.push(text)
        used.push(abstract.section)
      }
    }
    if (motivation) {
      const text = splitSentences(motivation.text).slice(0, 2).join(' ')
      if (text) {
        lines.push(text)
        used.push(motivation.section)
      }
    }
    if (used.length === 0 && chunks.length > 0) {
      const text = splitSentences(chunks[0].text).slice(0, 3).join(' ')
      if (text) {
        lines.push(text)
        used.push(chunks[0].section)
      }
    }
  } catch {
    lines.push('*(The full spec text is not available locally, so this summary uses the dataset metadata only.)*')
  }
  if (used.length > 0) lines.push(sourceNote(used, false, false))

  if (eip.requires.length > 0) {
    lines.push(`**Requires:** ${eip.requires.map((id) => inlineRef(id, byId)).join(', ')}.`)
    for (const id of eip.requires) if (byId.has(id)) citations.push(id)
  }
  const requiredBy = ctx.requiredBy.get(eip.id) ?? []
  if (requiredBy.length > 0) {
    const shown = requiredBy.slice(0, 5)
    const rest = requiredBy.length - shown.length
    lines.push(
      `**Required by:** ${shown.map((id) => inlineRef(id, byId)).join(', ')}${rest > 0 ? `, and ${rest} more` : ''}.`,
    )
    for (const id of shown) if (byId.has(id)) citations.push(id)
  }

  return { markdown: lines.join('\n\n'), citations, authorKeys: [] }
}

/** "X vs Y": per-proposal summaries plus a metadata-grounded difference list. */
export async function comparisonAnswer(a: Eip, b: Eip, ctx: QaContext): Promise<QaAnswer> {
  const byId = eipsById(ctx.eips)
  const [leadA, leadB] = await Promise.all([leadFor(a, 3), leadFor(b, 3)])

  const lines: string[] = [`Here is how **${designation(a)}** and **${designation(b)}** compare.`]
  const pairs: Array<[Eip, LeadText | null]> = [
    [a, leadA],
    [b, leadB],
  ]
  for (const [eip, lead] of pairs) {
    lines.push(`### ${designation(eip)}: ${escapeMd(eip.title)}`)
    lines.push(metaLine(eip))
    if (eip.description) lines.push(escapeMd(eip.description))
    if (lead) {
      lines.push(lead.text)
      lines.push(sourceNote([lead.section], false, false))
    }
  }

  lines.push('### How they differ')
  const diffs: string[] = [
    `- **${designation(a)}** is ${typePhrase(a)} (${a.status}, created ${a.created}), while **${designation(b)}** is ${typePhrase(b)} (${b.status}, created ${b.created}).`,
  ]
  if (a.description) diffs.push(`- ${designation(a)}: ${escapeMd(a.description)}`)
  if (b.description) diffs.push(`- ${designation(b)}: ${escapeMd(b.description)}`)
  if (a.requires.includes(b.id)) diffs.push(`- ${designation(a)} builds directly on ${designation(b)}.`)
  if (b.requires.includes(a.id)) diffs.push(`- ${designation(b)} builds directly on ${designation(a)}.`)
  const common = a.requires.filter((id) => b.requires.includes(id))
  if (common.length > 0) {
    diffs.push(`- Both require ${common.map((id) => inlineRef(id, byId)).join(', ')}.`)
  } else if (a.requires.length > 0 || b.requires.length > 0) {
    const requiresLine = (eip: Eip) =>
      eip.requires.length > 0
        ? `${designation(eip)} requires ${eip.requires.map((id) => inlineRef(id, byId)).join(', ')}`
        : `${designation(eip)} lists no required proposals`
    diffs.push(`- ${requiresLine(a)}; ${requiresLine(b)}.`)
  }
  lines.push(diffs.join('\n'))

  return { markdown: lines.join('\n\n'), citations: [a.id, b.id], authorKeys: [] }
}
