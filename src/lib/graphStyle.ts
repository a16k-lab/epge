import type { EipCategory, EipStatus } from '../types'

export const ALL_STATUSES: EipStatus[] = [
  'Living',
  'Final',
  'Last Call',
  'Review',
  'Draft',
  'Idea',
  'Stagnant',
  'Withdrawn',
  'Moved',
  'Unknown',
]

export const ALL_CATEGORIES: EipCategory[] = [
  'Core',
  'Networking',
  'Interface',
  'ERC',
  'Meta',
  'Informational',
  'Unknown',
]

/** Node fill color by proposal status. */
export const STATUS_COLORS: Record<EipStatus, string> = {
  Living: '#2dd4bf',
  Final: '#22c55e',
  'Last Call': '#a78bfa',
  Review: '#eab308',
  Draft: '#60a5fa',
  Idea: '#94a3b8',
  Stagnant: '#a1887f',
  Withdrawn: '#ef4444',
  Moved: '#f97316',
  Unknown: '#64748b',
}

/** Cytoscape node shape by proposal category. */
export const CATEGORY_SHAPES: Record<EipCategory, string> = {
  Core: 'ellipse',
  Networking: 'diamond',
  Interface: 'triangle',
  ERC: 'round-rectangle',
  Meta: 'hexagon',
  Informational: 'star',
  Unknown: 'pentagon',
}

/** Unicode glyph mirroring each category shape, for legends and filter rows. */
export const CATEGORY_GLYPHS: Record<EipCategory, string> = {
  Core: '●',
  Networking: '◆',
  Interface: '▲',
  ERC: '■',
  Meta: '⬢',
  Informational: '★',
  Unknown: '⬟',
}
