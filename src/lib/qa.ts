import type { Eip, EipCategory, EipStatus } from '../types'
import type { Author, AuthorIndex } from './authors'
import type { LearningIndex } from './learning'
import { ALL_CATEGORIES, ALL_STATUSES } from './graphStyle'
import {
  authorAnchor,
  designation,
  escapeMd,
  inlineRef,
  joinAnd,
  plural,
  proposalBullet,
  refById,
  typePhrase,
} from './qa/format'
import {
  DIFFICULTY_INTENT,
  LEARNING_PATH_INTENT,
  difficultyAnswer,
  learningPathAnswer,
} from './qa/learning'
import { eipsById, resolveAuthors, resolveProposals } from './qa/resolve'
import { comparisonAnswer, conceptualAnswer, summaryAnswer } from './qa/retrieval'
import { contentTerms } from './qa/text'

export interface QaContext {
  eips: Eip[]
  /** For each proposal id, the ids of proposals that require it. */
  requiredBy: Map<number, number[]>
  authorIndex: AuthorIndex
  /** Difficulty scores and reading paths; enables "how hard is X to learn" answers. */
  learningIndex?: LearningIndex
}

export interface QaAnswer {
  /**
   * Markdown body. EIP-N / ERC-N references become clickable proposal links in
   * the panel; author mentions can be linked with <a data-author-key="..."> HTML.
   */
  markdown: string
  /** Proposal ids the answer drew on, in citation order. */
  citations: number[]
  /** Author keys referenced by author-centric answers. */
  authorKeys: string[]
}

/* Intent patterns, matched against the lowercased question. */

const WHO_WROTE =
  /\bwho\s+(?:wrote|authored|created|designed|proposed|made|is behind|came up with)\b|\bauthors?\s+of\b|\bwritten by\b|\bauthored by\b|\bcreated by\b|\bhow\s+many\s+(?:people|authors?|contributors?)\b/
const CONTRIBUTIONS =
  /\bcontribut\w*\b|\bwrote\b|\bwrite\b|\bwritten\b|\bauthor\w*\b|\bwork\w*\s+on\b|\bproposals?\s+(?:by|from|of)\b|\bcreated\b|\binvolved\b/
const DEPENDENCIES =
  /\bdepend\w*\b|\brequir\w*\b|\bprerequisit\w*\b|\bbuilds?\s+(?:up)?on\b|\bbuilt\s+(?:up)?on\b|\bbased\s+on\b|\brel(?:y|ies)\s+on\b|\bextends?\b/
const COMPARISON = /\bdifference\s+between\b|\bdiffer\b|\bcompares?\b|\bcompared\b|\bvs\.?\b|\bversus\b/
const METADATA =
  /\bstatus\b|\bwhen\s+was\b|\bcreated\b|\bcreation\s+date\b|\bwhat\s+(?:type|category|kind)\b|\bhow\s+old\b/
// "total" alone is far too broad ("total supply", "total difficulty"); it only
// signals a count in phrasings like "total number of" or "in total".
const AGGREGATE = /\bhow\s+many\b|\bcount\s+of\b|\bnumber\s+of\b|\btotal\s+(?:number|count)\b|\bin\s+total\b/
const SUMMARY =
  /\bwhat(?:'s|s| is| are| does)\b|\bexplain\b|\btell\s+me\s+about\b|\bdescribe\b|\bsummar\w*\b|\boverview\b/

/* Dependency direction hints. */

// "required by EIP-N" names the proposal doing the requiring, so it asks for
// N's own requirements (outgoing); a stranded "required by?" at the end asks
// for the dependents (incoming).
const OUTGOING_HINT =
  /\bwhat\s+(?:does|do)\b|\bdependencies\s+of\b|\bprerequisites?\b|\brequirements\s+of\b|\brequired\s+by\s+(?:the\s+)?(?:eip|erc|#|\d)/
const INCOMING_HINT =
  /\brequired\s+by\s*\??\s*$|\bdependents?\b|\bdepends?\s+on\s+(?:this|it)\b|\b(?:which|what|who)\b(?!\s+(?:does|do|is|are))[^?]{0,60}?\b(?:depend|requir(?!ed\s+by)|rel(?:y|ies)|build|based|extend|use)/

function dedupe(ids: number[]): number[] {
  return [...new Set(ids)]
}

/**
 * Topical terms left once dependency-relation words are removed (post-stem).
 * "What does EIP-1559 require wallets to change?" keeps [wallet, chang], so it
 * is about spec content; "Which proposals require EIP-1559?" keeps nothing, so
 * it is about the dependency graph.
 */
function nonRelationTerms(question: string): string[] {
  return contentTerms(question).filter(
    (t) =>
      !/^(?:depend|requir|prerequisit)/.test(t) &&
      !['build', 'built', 'bas', 'rely', 'extend'].includes(t),
  )
}

function helpAnswer(): QaAnswer {
  const lines = [
    'Ask a question about the Ethereum proposal dataset, for example:',
    [
      '- What is EIP-4844?',
      '- Which proposals depend on EIP-1559?',
      '- Who wrote ERC-4337?',
      '- What did Jack Boyuan Xu (@boyuanx) contribute?',
      '- How many ERCs are Final?',
    ].join('\n'),
  ]
  return { markdown: lines.join('\n\n'), citations: [], authorKeys: [] }
}

function dependenciesAnswer(eip: Eip, lower: string, ctx: QaContext): QaAnswer {
  const byId = eipsById(ctx.eips)
  const requiredBy = ctx.requiredBy.get(eip.id) ?? []
  let showOut = OUTGOING_HINT.test(lower)
  let showIn = INCOMING_HINT.test(lower)
  if (!showOut && !showIn) {
    showOut = true
    showIn = true
  }

  const summaryBits: string[] = []
  if (showOut) {
    summaryBits.push(
      eip.requires.length === 0
        ? 'lists no required proposals'
        : `requires ${eip.requires.length} ${plural(eip.requires.length, 'proposal')}`,
    )
  }
  if (showIn) {
    summaryBits.push(
      requiredBy.length === 0
        ? 'is not required by any proposal in the dataset'
        : `is required by ${requiredBy.length} ${plural(requiredBy.length, 'proposal')}`,
    )
  }

  const citations: number[] = [eip.id]
  const bulletsFor = (ids: number[]): string =>
    ids
      .map((id) => {
        const target = byId.get(id)
        if (!target) return `- ${refById(id, byId)} (not in this dataset)`
        citations.push(id)
        return proposalBullet(target)
      })
      .join('\n')

  const lines: string[] = [
    `**${designation(eip)}** (${escapeMd(eip.title)}, ${eip.status}) ${joinAnd(summaryBits)}.`,
  ]
  if (showOut && eip.requires.length > 0) {
    lines.push(`### ${designation(eip)} requires`)
    lines.push(bulletsFor(eip.requires))
  }
  if (showIn && requiredBy.length > 0) {
    const shown = requiredBy.slice(0, 40)
    lines.push(`### Proposals that require ${designation(eip)}`)
    lines.push(bulletsFor(shown))
    if (requiredBy.length > shown.length) {
      lines.push(`...and ${requiredBy.length - shown.length} more.`)
    }
  }
  return { markdown: lines.join('\n\n'), citations: dedupe(citations), authorKeys: [] }
}

/** "Does X depend on Y?" with two resolved proposals: check the edge directly. */
function relationAnswer(a: Eip, b: Eip, ctx: QaContext): QaAnswer {
  const byId = eipsById(ctx.eips)
  const aRequiresB = a.requires.includes(b.id)
  const bRequiresA = b.requires.includes(a.id)
  const lines: string[] = []
  if (aRequiresB) {
    lines.push(
      `Yes: **${designation(a)}** (${escapeMd(a.title)}) lists **${designation(b)}** (${escapeMd(b.title)}) among its required proposals.`,
    )
  }
  if (bRequiresA) {
    lines.push(
      `**${designation(b)}** (${escapeMd(b.title)}) lists **${designation(a)}** (${escapeMd(a.title)}) among its required proposals.`,
    )
  }
  if (!aRequiresB && !bRequiresA) {
    lines.push(
      `Neither **${designation(a)}** nor **${designation(b)}** lists the other as a direct requirement.`,
    )
  }
  const common = a.requires.filter((id) => b.requires.includes(id))
  if (common.length > 0) {
    lines.push(`Both build on ${common.map((id) => inlineRef(id, byId)).join(', ')}.`)
  }
  const requiresLine = (eip: Eip): string =>
    eip.requires.length > 0
      ? `**${designation(eip)}** requires: ${eip.requires.map((id) => refById(id, byId)).join(', ')}.`
      : `**${designation(eip)}** lists no required proposals.`
  lines.push(requiresLine(a))
  lines.push(requiresLine(b))
  return {
    markdown: lines.join('\n\n'),
    citations: dedupe([a.id, b.id, ...common]),
    authorKeys: [],
  }
}

function proposalAuthorsAnswer(eip: Eip, ctx: QaContext): QaAnswer {
  const refs = ctx.authorIndex.refsByEip.get(eip.id) ?? []
  if (refs.length === 0) {
    return {
      markdown: `**${designation(eip)}** (${escapeMd(eip.title)}) has no parsed author list. The raw frontmatter says: ${escapeMd(eip.authors || 'nothing')}.`,
      citations: [eip.id],
      authorKeys: [],
    }
  }
  const bullets = refs.map((ref) => {
    const full = ctx.authorIndex.byKey.get(ref.key)
    const extra =
      full && full.proposalIds.length > 1
        ? ` (${full.proposalIds.length} proposals in this dataset)`
        : ''
    return `- ${authorAnchor(ref)}${extra}`
  })
  const lines = [
    `**${designation(eip)}** (${escapeMd(eip.title)}, ${eip.status}) was authored by ${refs.length} ${plural(refs.length, 'person', 'people')}:`,
    bullets.join('\n'),
    'Click a name to open that contributor in the Authors graph.',
  ]
  return {
    markdown: lines.join('\n\n'),
    citations: [eip.id],
    authorKeys: refs.map((ref) => ref.key),
  }
}

function countBy<K extends string>(eips: Eip[], key: (eip: Eip) => K): Map<K, number> {
  const counts = new Map<K, number>()
  for (const eip of eips) {
    const k = key(eip)
    counts.set(k, (counts.get(k) ?? 0) + 1)
  }
  return counts
}

function formatCounts<K extends string>(counts: Map<K, number>, order: readonly K[]): string {
  return order
    .filter((k) => (counts.get(k) ?? 0) > 0)
    .map((k) => `${counts.get(k)} ${k}`)
    .join(', ')
}

function authorContributionsAnswer(matched: Author[], ctx: QaContext): QaAnswer {
  const byId = eipsById(ctx.eips)
  const author = matched[0]
  const works = author.proposalIds
    .map((id) => byId.get(id))
    .filter((e): e is Eip => e !== undefined)
  const count = works.length
  const lines: string[] = [
    `${authorAnchor(author)} authored **${count}** ${plural(count, 'proposal')} in this dataset.`,
  ]
  if (count > 0) {
    lines.push(`**By status:** ${formatCounts(countBy(works, (e) => e.status), ALL_STATUSES)}.`)
    lines.push(
      `**By category:** ${formatCounts(countBy(works, (e) => e.category), ALL_CATEGORIES)}.`,
    )
    lines.push(`### Proposals by ${escapeMd(author.name)}`)
    lines.push(works.map(proposalBullet).join('\n'))
  }
  if (matched.length > 1) {
    lines.push(
      `Your question also matched: ${matched.slice(1).map((a) => authorAnchor(a)).join(', ')}.`,
    )
  }
  return {
    markdown: lines.join('\n\n'),
    citations: works.map((e) => e.id),
    authorKeys: matched.map((a) => a.key),
  }
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}

function metadataAnswer(eip: Eip, lower: string): QaAnswer {
  const name = `**${designation(eip)}** (${escapeMd(eip.title)})`
  let headline: string
  if (/\bstatus\b/.test(lower)) headline = `${name} has status **${eip.status}**.`
  else if (/\bwhen\b|\bcreat\w*\b|\bhow\s+old\b|\bdate\b/.test(lower)) {
    headline = `${name} was created on ${eip.created}.`
  } else if (/\btype\b|\bcategory\b|\bkind\b/.test(lower)) {
    headline = `${name} is ${typePhrase(eip)}.`
  } else {
    headline = `${name} is ${typePhrase(eip)} with status **${eip.status}**, created ${eip.created}.`
  }
  const facts = [
    `- Status: **${eip.status}**`,
    `- Type: ${eip.type}`,
    `- Category: ${eip.category}`,
    `- Created: ${eip.created}`,
    `- Authors: ${escapeMd(eip.authors)}`,
  ].join('\n')
  const lines = [headline]
  if (eip.description) lines.push(escapeMd(eip.description))
  lines.push(facts)
  lines.push(`[Read the full spec on ${hostnameOf(eip.url)}](${eip.url})`)
  return { markdown: lines.join('\n\n'), citations: [eip.id], authorKeys: [] }
}

function breakdownTable(header: string, rows: Array<[string, number]>): string {
  const body = rows
    .filter(([, count]) => count > 0)
    .map(([label, count]) => `| ${label} | ${count} |`)
    .join('\n')
  return `| ${header} | Count |\n| --- | --- |\n${body}`
}

function aggregateAnswer(lower: string, ctx: QaContext): QaAnswer {
  if (/\bauthors?\b|\bcontributors?\b/.test(lower)) {
    const authors = ctx.authorIndex.authors
    const top = authors.slice(0, 5)
    const lines = [
      `The dataset credits **${authors.length}** unique contributors across ${ctx.eips.length} proposals.`,
      '**Most prolific contributors:**',
      top
        .map((a) => `- ${authorAnchor(a)}: ${a.proposalIds.length} ${plural(a.proposalIds.length, 'proposal')}`)
        .join('\n'),
    ]
    return { markdown: lines.join('\n\n'), citations: [], authorKeys: top.map((a) => a.key) }
  }

  const byId = eipsById(ctx.eips)
  // "s?" accepts plural phrasings like "how many drafts are there?".
  const statuses = ALL_STATUSES.filter(
    (s): s is EipStatus => s !== 'Unknown' && new RegExp(`\\b${s.toLowerCase()}s?\\b`).test(lower),
  )
  const categories: EipCategory[] = []
  if (/\bercs?\b/.test(lower)) categories.push('ERC')
  if (/\bcore\b/.test(lower)) categories.push('Core')
  if (/\bnetworking\b/.test(lower)) categories.push('Networking')
  if (/\binterfaces?\b/.test(lower)) categories.push('Interface')
  if (/\bmeta\b/.test(lower)) categories.push('Meta')
  if (/\binformational\b/.test(lower)) categories.push('Informational')
  const standardsOnly = /\bstandards\s+track\b/.test(lower)

  const matches = ctx.eips.filter(
    (e) =>
      (statuses.length === 0 || statuses.includes(e.status)) &&
      (categories.length === 0 || categories.includes(e.category)) &&
      (!standardsOnly || e.type === 'Standards Track'),
  )

  const subject =
    categories.length === 1
      ? categories[0] === 'ERC'
        ? 'ERCs'
        : `${categories[0]} proposals`
      : categories.length > 1
        ? `${joinAnd(categories)} proposals`
        : 'proposals'
  const standardsPart = standardsOnly ? ' on the Standards Track' : ''
  const headline =
    statuses.length > 0
      ? `**${matches.length}** ${subject}${standardsPart} are ${joinAnd(statuses.map((s) => `**${s}**`))}.`
      : `The dataset contains **${matches.length}** ${subject}${standardsPart}.`

  let table: string
  if (statuses.length > 0 && categories.length === 0) {
    table = breakdownTable(
      'Category',
      ALL_CATEGORIES.map((c) => [c, matches.filter((e) => e.category === c).length]),
    )
  } else {
    const base = ctx.eips.filter(
      (e) =>
        (categories.length === 0 || categories.includes(e.category)) &&
        (!standardsOnly || e.type === 'Standards Track'),
    )
    table = breakdownTable(
      'Status',
      ALL_STATUSES.map((s) => [s, base.filter((e) => e.status === s).length]),
    )
  }

  const samples = matches.slice(0, 5)
  const lines = [headline, table]
  if (samples.length > 0) {
    lines.push(`**Examples:** ${samples.map((e) => inlineRef(e.id, byId)).join(', ')}.`)
  }
  return { markdown: lines.join('\n\n'), citations: samples.map((e) => e.id), authorKeys: [] }
}

/**
 * Answers a question entirely locally: exact answers from the dataset and the
 * dependency graph where possible, spec-text retrieval with verbatim quotes
 * otherwise. The only I/O is fetching local /specs/<id>.md files.
 */
export async function answerQuestion(question: string, ctx: QaContext): Promise<QaAnswer> {
  const trimmed = question.trim()
  if (!trimmed) return helpAnswer()

  const lower = trimmed.toLowerCase()
  const proposals = resolveProposals(trimmed, ctx)
  const authors = resolveAuthors(trimmed, ctx)

  if (proposals.length > 0 && WHO_WROTE.test(lower)) {
    return proposalAuthorsAnswer(proposals[0], ctx)
  }
  if (authors.length > 0 && CONTRIBUTIONS.test(lower)) {
    return authorContributionsAnswer(authors, ctx)
  }
  if (proposals.length >= 2 && DEPENDENCIES.test(lower)) {
    return relationAnswer(proposals[0], proposals[1], ctx)
  }
  // Learning-tree intents: only when the difficulty index is loaded and the
  // question both names a proposal and asks about difficulty or a reading
  // path. These win over the dependency-graph and retrieval branches for
  // "prerequisites"/"read before" phrasings, but the null guards fall through
  // to existing behavior when a proposal has no learning info.
  if (ctx.learningIndex && proposals.length > 0) {
    if (DIFFICULTY_INTENT.test(lower)) {
      const answer = difficultyAnswer(proposals[0], ctx)
      if (answer) return answer
    }
    if (LEARNING_PATH_INTENT.test(lower)) {
      const answer = learningPathAnswer(proposals[0], ctx)
      if (answer) return answer
    }
  }
  // Only route to the dependency graph when the question carries no topical
  // terms beyond the relation words themselves; "What does EIP-1559 require
  // wallets to change?" is a spec-content question, not a graph question.
  if (proposals.length > 0 && DEPENDENCIES.test(lower) && nonRelationTerms(trimmed).length === 0) {
    return dependenciesAnswer(proposals[0], lower, ctx)
  }
  if (proposals.length >= 2 && COMPARISON.test(lower)) {
    return comparisonAnswer(proposals[0], proposals[1], ctx)
  }
  if (proposals.length > 0 && METADATA.test(lower)) {
    return metadataAnswer(proposals[0], lower)
  }
  if (AGGREGATE.test(lower)) {
    // A counting question about a specific person is a per-author answer, and
    // one about a specific proposal is never a dataset-wide count.
    if (authors.length > 0) return authorContributionsAnswer(authors, ctx)
    if (proposals.length === 0) return aggregateAnswer(lower, ctx)
  }
  if (proposals.length === 1 && (SUMMARY.test(lower) || contentTerms(trimmed).length === 0)) {
    if (contentTerms(trimmed).length <= 1) return summaryAnswer(proposals[0], ctx)
  }
  return conceptualAnswer(trimmed, proposals, ctx)
}
