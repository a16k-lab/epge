import type { Eip } from '../types'

export type DifficultyLevel = 1 | 2 | 3 | 4 | 5

export const ALL_DIFFICULTY_LEVELS: DifficultyLevel[] = [1, 2, 3, 4, 5]

export const DIFFICULTY_LABELS: Record<DifficultyLevel, string> = {
  1: 'Beginner',
  2: 'Easy',
  3: 'Intermediate',
  4: 'Advanced',
  5: 'Expert',
}

export const DIFFICULTY_COLORS: Record<DifficultyLevel, string> = {
  1: '#22c55e',
  2: '#a3e635',
  3: '#eab308',
  4: '#f97316',
  5: '#ef4444',
}

export interface LearningInfo {
  id: number
  level: DifficultyLevel
  /** Normalized 0..1 difficulty score behind the level. */
  score: number
  /** Longest prerequisite chain under this proposal. */
  depth: number
  directPrereqs: number
  /** Transitive prerequisite count. */
  totalPrereqs: number
  specWords: number
}

export interface LearningIndex {
  byId: Map<number, LearningInfo>
  /** Prerequisites-first reading order that ends at the target proposal. */
  pathTo: (id: number) => number[]
}

export interface LearningTrack {
  id: string
  title: string
  description: string
  steps: number[]
}

/** Curated story-like journeys; steps missing from the dataset are skipped at render time. */
export const LEARNING_TRACKS: LearningTrack[] = [
  {
    id: 'core-fundamentals',
    title: 'Ethereum core fundamentals',
    description: 'How proposals work, replay protection, typed transactions, and the fee market.',
    steps: [1, 155, 2718, 1559],
  },
  {
    id: 'token-standards',
    title: 'Token standards journey',
    description: 'From fungible tokens to NFTs and tokenized vaults.',
    steps: [20, 165, 721, 1155, 4626],
  },
  {
    id: 'gas-and-fees',
    title: 'Gas and the fee market',
    description: 'Typed transactions, access lists, EIP-1559, and blob-carrying transactions.',
    steps: [2718, 2930, 1559, 4844],
  },
  {
    id: 'account-abstraction',
    title: 'Account abstraction',
    // 7702 (native delegation) is a prerequisite of ERC-4337, so it is read
    // before 4337 to keep the path prerequisites-first, with 4337 as the goal.
    description: 'Contract signatures, meta transactions, native delegation, and ERC-4337.',
    steps: [1271, 2771, 7702, 4337],
  },
  {
    id: 'nft-deep-dive',
    title: 'NFT deep dive',
    description: 'Interfaces, the NFT standard, royalties, and token-bound accounts.',
    steps: [165, 721, 2981, 6551],
  },
  {
    id: 'staking-consensus',
    title: 'Staking and consensus plumbing',
    description: 'Beacon withdrawals, the beacon root, exits, and larger validators.',
    steps: [4895, 4788, 7002, 7251],
  },
]

const CATEGORY_KNOWLEDGE: Record<string, string[]> = {
  Core: [
    'Ethereum protocol fundamentals: blocks, transactions, gas',
    'Execution and consensus layer basics',
  ],
  Networking: ['Peer-to-peer networking concepts (devp2p)'],
  Interface: ['JSON-RPC and how clients expose APIs'],
  ERC: ['Smart contract and Solidity basics'],
  Meta: ['How the EIP process works (EIP-1)'],
  Informational: ['General Ethereum background'],
  Unknown: ['General Ethereum background'],
}

/** Baseline knowledge suggested before reading a proposal, beyond its explicit requires. */
export function knowledgeFor(eip: Eip, info: LearningInfo): string[] {
  const items = [...(CATEGORY_KNOWLEDGE[eip.category] ?? CATEGORY_KNOWLEDGE.Unknown)]
  if (info.level >= 4) items.push('Comfort reading formal, spec-style documents')
  return items
}

export function buildLearningIndex(eips: Eip[]): LearningIndex {
  const byEip = new Map(eips.map((e) => [e.id, e]))

  // Longest chain and transitive prerequisite sets, memoized. Cycles in the
  // requires data (rare, but author-written) are cut by treating in-progress
  // nodes as depth 0.
  const depths = new Map<number, number>()
  const transitive = new Map<number, Set<number>>()
  const visiting = new Set<number>()

  const visit = (id: number): { depth: number; all: Set<number> } => {
    const cachedDepth = depths.get(id)
    const cachedAll = transitive.get(id)
    if (cachedDepth !== undefined && cachedAll) return { depth: cachedDepth, all: cachedAll }
    if (visiting.has(id)) return { depth: 0, all: new Set() }
    visiting.add(id)
    const eip = byEip.get(id)
    let depth = 0
    const all = new Set<number>()
    if (eip) {
      for (const req of eip.requires) {
        if (!byEip.has(req) || req === id) continue
        const sub = visit(req)
        depth = Math.max(depth, sub.depth + 1)
        all.add(req)
        for (const t of sub.all) all.add(t)
      }
    }
    visiting.delete(id)
    // A requires-cycle can pull a node's own id into its transitive set (a
    // descendant, cut mid-cycle, copies up a set that named this node). A
    // proposal is never its own prerequisite, so drop it before memoizing.
    all.delete(id)
    depths.set(id, depth)
    transitive.set(id, all)
    return { depth, all }
  }

  let maxWords = 1
  for (const eip of eips) maxWords = Math.max(maxWords, eip.specWords ?? 0)

  const byId = new Map<number, LearningInfo>()
  for (const eip of eips) {
    const { depth, all } = visit(eip.id)
    const words = eip.specWords ?? 0
    const depthNorm = Math.min(1, depth / 6)
    const prereqNorm = Math.min(1, all.size / 15)
    const wordsNorm = Math.min(1, Math.log1p(words) / Math.log1p(Math.min(maxWords, 9000)))
    const score = 0.4 * depthNorm + 0.3 * prereqNorm + 0.3 * wordsNorm
    // Thresholds are calibrated to the real score distribution: even a short
    // spec contributes ~0.16 from the words term alone, so a naive first cut of
    // 0.16 left "Beginner" almost unreachable (2 of ~1200 proposals). 0.22
    // keeps Beginner for genuinely foundational proposals (shallow, few
    // prerequisites, short spec) while the upper cuts stay well spread.
    const level: DifficultyLevel =
      score < 0.22 ? 1 : score < 0.34 ? 2 : score < 0.5 ? 3 : score < 0.68 ? 4 : 5
    byId.set(eip.id, {
      id: eip.id,
      level,
      score,
      depth,
      directPrereqs: eip.requires.filter((r) => byEip.has(r) && r !== eip.id).length,
      totalPrereqs: all.size,
      specWords: words,
    })
  }

  const pathTo = (target: number): number[] => {
    const targetSet = transitive.get(target)
    if (!targetSet) return byEip.has(target) ? [target] : []
    const members = new Set(targetSet)
    members.add(target)
    // Kahn's topological sort over the prerequisite subgraph, preferring the
    // easiest (then oldest) available proposal at every step: a story-like
    // order that never reads a proposal before its prerequisites.
    const indegree = new Map<number, number>()
    const dependents = new Map<number, number[]>()
    for (const id of members) {
      const eip = byEip.get(id)
      if (!eip) continue
      let count = 0
      for (const req of eip.requires) {
        if (!members.has(req) || req === id) continue
        count += 1
        const list = dependents.get(req)
        if (list) list.push(id)
        else dependents.set(req, [id])
      }
      indegree.set(id, count)
    }
    const compare = (a: number, b: number) => {
      const scoreA = byId.get(a)?.score ?? 0
      const scoreB = byId.get(b)?.score ?? 0
      if (scoreA !== scoreB) return scoreA - scoreB
      const createdA = byEip.get(a)?.created ?? ''
      const createdB = byEip.get(b)?.created ?? ''
      if (createdA !== createdB) return createdA < createdB ? -1 : 1
      return a - b
    }
    const ready: number[] = []
    for (const [id, count] of indegree) {
      if (count === 0) ready.push(id)
    }
    const order: number[] = []
    while (ready.length > 0) {
      ready.sort(compare)
      const next = ready.shift() as number
      order.push(next)
      for (const dep of dependents.get(next) ?? []) {
        const left = (indegree.get(dep) ?? 1) - 1
        indegree.set(dep, left)
        if (left === 0) ready.push(dep)
      }
    }
    // A cycle would leave members unordered; append them so nothing is lost.
    if (order.length < members.size) {
      for (const id of members) {
        if (!order.includes(id)) order.push(id)
      }
    }
    if (order[order.length - 1] !== target) {
      const idx = order.indexOf(target)
      if (idx !== -1) order.splice(idx, 1)
      order.push(target)
    }
    return order
  }

  return { byId, pathTo }
}
