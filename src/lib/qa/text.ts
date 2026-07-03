/** Tokenization, stemming, sentence splitting, and spec chunking for the QA engine. */

const STOPWORD_LIST = [
  'a', 'about', 'above', 'after', 'again', 'all', 'also', 'am', 'an', 'and', 'any', 'are',
  'as', 'at', 'be', 'because', 'been', 'before', 'being', 'below', 'between', 'both', 'but',
  'by', 'can', 'cannot', 'could', 'did', 'do', 'does', 'doing', 'done', 'down', 'during',
  'each', 'few', 'for', 'from', 'further', 'had', 'has', 'have', 'having', 'he', 'her',
  'here', 'hers', 'him', 'his', 'how', 'i', 'if', 'in', 'into', 'is', 'it', 'its', 'itself',
  'just', 'like', 'many', 'may', 'me', 'might', 'more', 'most', 'much', 'must', 'my', 'no',
  'nor', 'not', 'of', 'off', 'on', 'once', 'only', 'or', 'other', 'our', 'ours', 'out',
  'over', 'own', 'same', 'shall', 'she', 'should', 'so', 'some', 'such', 'than', 'that',
  'the', 'their', 'theirs', 'them', 'then', 'there', 'these', 'they', 'this', 'those',
  'through', 'to', 'too', 'under', 'until', 'up', 'very', 'was', 'we', 'were', 'what',
  'when', 'where', 'which', 'while', 'who', 'whom', 'why', 'will', 'with', 'would', 'you',
  'your', 'yours',
]

export const STOPWORDS = new Set(STOPWORD_LIST)

/** Light suffix stripping so query and spec vocabulary line up (plural/ing/ed/e). */
export function stem(token: string): string {
  let t = token
  if (t.length > 4 && t.endsWith('ies')) t = `${t.slice(0, -3)}y`
  else if (t.length > 5 && t.endsWith('ing')) t = t.slice(0, -3)
  else if (t.length > 4 && t.endsWith('ed')) t = t.slice(0, -2)
  else if (t.length > 3 && t.endsWith('s') && !t.endsWith('ss') && !t.endsWith('us') && !t.endsWith('is')) {
    t = t.slice(0, -1)
  }
  if (t.length > 4 && t.endsWith('e')) t = t.slice(0, -1)
  return t
}

/** Lowercased, stopword-filtered, stemmed tokens. */
export function tokenize(text: string): string[] {
  const tokens: string[] = []
  for (const match of text.toLowerCase().matchAll(/[a-z0-9]+/g)) {
    const raw = match[0]
    if (STOPWORDS.has(raw)) continue
    tokens.push(stem(raw))
  }
  return tokens
}

/** Generic question-framing terms that carry no topical meaning (compared post-stem). */
const INTENT_TERMS = new Set([
  'eip', 'erc', 'proposal', 'explain', 'describ', 'tell', 'summariz', 'summary',
  'overview', 'mean', 'work', 'question', 'know',
])

/** Topical query terms: everything left after stopwords, numbers, and framing words. */
export function contentTerms(question: string): string[] {
  return tokenize(question).filter((t) => !/^\d+$/.test(t) && !INTENT_TERMS.has(t))
}

const ABBREV_END = /\b(?:e\.g|i\.e|etc|vs|cf|resp|approx|fig|sec|no|al|dr|mr|mrs|st)\.$/i

/** Splits prose into sentences, merging fragments created by common abbreviations. */
export function splitSentences(text: string): string[] {
  const parts = text.split(/(?<=[.!?])\s+(?=["'(]?[A-Z0-9])/)
  const out: string[] = []
  for (const part of parts) {
    const trimmed = part.trim()
    if (!trimmed) continue
    const prev = out.length > 0 ? out[out.length - 1] : null
    if (prev && (ABBREV_END.test(prev) || prev.length < 12)) {
      out[out.length - 1] = `${prev} ${trimmed}`
    } else {
      out.push(trimmed)
    }
  }
  return out
}

/** Removes inline markdown syntax, keeping the readable sentence text. */
export function stripInline(text: string): string {
  // Shield inline code spans first so their content ("chain_id", "x < y",
  // "Promise<Array<string>>") is not mangled by the tag or emphasis rules.
  const codeSpans: string[] = []
  const shielded = text.replace(/`+([^`]*)`+/g, (_all, inner: string) => {
    codeSpans.push(inner)
    return `\u0000${codeSpans.length - 1}\u0000`
  })
  const stripped = shielded
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\[[^\]]*\]/g, '$1')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    // Only strip things that look like actual HTML tags; a bare "<" in prose
    // ("a < b") must not swallow the text up to the next ">".
    .replace(/<\/?[a-zA-Z][^<>]*>/g, ' ')
    .replace(/(\*\*|__)([^*_]+)\1/g, '$2')
    // Single "_" is not treated as emphasis: snake_case identifiers are far
    // more common in spec prose than underscore-italics.
    .replace(/\*([^*]+)\*/g, '$1')
  return stripped
    .replace(/\u0000(\d+)\u0000/g, (_all, index: string) => codeSpans[Number(index)] ?? '')
    .replace(/\s+/g, ' ')
    .trim()
}

export interface SpecChunk {
  eipId: number
  /** Heading of the section the chunk came from ("Abstract", "Motivation", ...). */
  section: string
  /** Plain sentence text with code blocks and tables removed. */
  text: string
  hasCode: boolean
  hasTable: boolean
}

const MAX_CHUNK_CHARS = 4000

/** Splits a spec's markdown into per-heading chunks of plain prose. */
export function chunkSpec(eipId: number, markdown: string): SpecChunk[] {
  const chunks: SpecChunk[] = []
  let section = 'Preamble'
  let buffer: string[] = []
  let hasCode = false
  let hasTable = false
  let inFence = false

  const flush = () => {
    const text = stripInline(buffer.join(' '))
    if (text.length >= 40) {
      chunks.push({ eipId, section, text: text.slice(0, MAX_CHUNK_CHARS), hasCode, hasTable })
    }
    buffer = []
    hasCode = false
    hasTable = false
  }

  for (const line of markdown.split('\n')) {
    if (/^\s*(?:```|~~~)/.test(line)) {
      inFence = !inFence
      hasCode = true
      continue
    }
    if (inFence) continue
    const heading = /^(#{1,3})\s+(.+?)\s*#*\s*$/.exec(line)
    if (heading) {
      flush()
      section = stripInline(heading[2]) || section
      continue
    }
    if (/^\s*\|/.test(line)) {
      hasTable = true
      continue
    }
    const content = line
      .replace(/^#+\s*/, '')
      .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')
      .replace(/^\s*>\s?/, '')
      .trim()
    if (content) buffer.push(content)
  }
  flush()
  return chunks
}
