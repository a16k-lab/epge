/** Offline learning answers: difficulty of a proposal and its reading path. */

import type { Eip } from '../../types'
import { DIFFICULTY_LABELS } from '../learning'
import type { QaAnswer, QaContext } from '../qa'
import { designation, escapeMd, inlineRef, plural } from './format'
import { eipsById } from './resolve'

/**
 * Case-insensitive triggers for "how hard is X to learn". Every alternative
 * requires an explicit learning verb (learn/understand/read/grasp/study) so
 * that Ethereum's own "difficulty" concepts (total difficulty, the difficulty
 * bomb, the difficulty adjustment algorithm) and phrasings like "how complex
 * is the fee market" are left to the spec-content branches.
 */
export const DIFFICULTY_INTENT =
  /\bhow\s+(?:hard|difficult|complex|tough|challenging)\b[^?]*\bto\s+(?:learn|understand|read|grasp|study)\b|\b(?:hard|difficult|tough|challenging|complex)\s+to\s+(?:learn|understand|read|grasp|study)\b/

/**
 * Case-insensitive triggers for "what should I read before X" / reading path.
 * Deliberately does NOT fire on the bare word "prerequisites"/"prereqs": a
 * plain "prerequisites of EIP-X" is a direct dependency-graph question and is
 * left to dependenciesAnswer. Only explicit reading-order phrasings ("before",
 * "learning path", "reading order", "in what order", "prerequisite reading",
 * etc.) route to the full topological path.
 */
export const LEARNING_PATH_INTENT =
  /\b(?:read|know|study|learn)\b[^?]*\bbefore\b|\bbefore\s+(?:reading|learning|studying)\b|\bhow\s+(?:do|should|can|would)\s+i\s+(?:learn|study|approach|start)\b|\blearning\s+path\b|\breading\s+(?:order|path)\b|\bwhat\s+comes\s+before\b|\bwhat\s+(?:do|should)\s+i\s+need\s+to\s+(?:know|read|learn)\b|\bin\s+what\s+order\b|\bwhere\s+(?:do|should)\s+i\s+(?:start|begin)\b|\bprerequisit\w*\s+(?:reading|order|path|first)\b/

/**
 * "How hard is X to learn?": headline difficulty label plus the factors behind
 * the score, ending with a pointer to the reading path when there are any
 * prerequisites.
 */
export function difficultyAnswer(eip: Eip, ctx: QaContext): QaAnswer | null {
  const index = ctx.learningIndex
  const info = index?.byId.get(eip.id)
  if (!info) return null

  const label = DIFFICULTY_LABELS[info.level]
  const lines: string[] = [
    `**${designation(eip)}** (${escapeMd(eip.title)}) rates as **${label}** to learn (difficulty level ${info.level} of 5).`,
  ]

  const factors: string[] = [
    `- Prerequisite depth: ${info.depth} ${plural(info.depth, 'level')} of chained requirements`,
    `- Prerequisites to read first: ${info.totalPrereqs} ${plural(info.totalPrereqs, 'proposal')} in total`,
    `- Direct prerequisites: ${info.directPrereqs} ${plural(info.directPrereqs, 'proposal')}`,
    `- Spec length: ${info.specWords} ${plural(info.specWords, 'word')}`,
  ]
  lines.push(factors.join('\n'))

  if (info.totalPrereqs > 0) {
    lines.push(
      `Ask "learning path for ${designation(eip)}" for a prerequisites-first reading order up to it.`,
    )
  } else {
    lines.push(
      `**${designation(eip)}** has no prerequisites in this dataset, so you can start with it directly.`,
    )
  }

  return { markdown: lines.join('\n\n'), citations: [eip.id], authorKeys: [] }
}

/**
 * "What should I read before X?": the prerequisites-first reading path from
 * learningIndex.pathTo, rendered as an ordered list ending at the goal.
 */
export function learningPathAnswer(eip: Eip, ctx: QaContext): QaAnswer | null {
  const index = ctx.learningIndex
  if (!index) return null
  const byId = eipsById(ctx.eips)
  const path = index.pathTo(eip.id)
  if (path.length === 0) return null

  if (path.length === 1) {
    const info = index.byId.get(eip.id)
    const labelPart = info ? ` (rated **${DIFFICULTY_LABELS[info.level]}** to learn)` : ''
    const lines = [
      `**${designation(eip)}** (${escapeMd(eip.title)}) is a foundational proposal${labelPart}: it has no prerequisites in this dataset, so you can start with it directly.`,
    ]
    return { markdown: lines.join('\n\n'), citations: [eip.id], authorKeys: [] }
  }

  const lines: string[] = [
    `Here is a prerequisites-first path to **${designation(eip)}**, from foundations to the goal:`,
  ]
  const steps = path.map((id, i) => {
    const info = index.byId.get(id)
    const labelPart = info ? ` : **${DIFFICULTY_LABELS[info.level]}**` : ''
    const goalPart = id === eip.id ? ' (the goal)' : ''
    return `${i + 1}. ${inlineRef(id, byId)}${labelPart}${goalPart}`
  })
  lines.push(steps.join('\n'))

  return {
    markdown: lines.join('\n\n'),
    citations: path.filter((id) => byId.has(id)),
    authorKeys: [],
  }
}
