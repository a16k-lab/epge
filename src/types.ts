export type EipStatus =
  | 'Idea'
  | 'Draft'
  | 'Review'
  | 'Last Call'
  | 'Final'
  | 'Stagnant'
  | 'Withdrawn'
  | 'Living'
  | 'Moved'
  | 'Unknown'

export type EipCategory =
  | 'Core'
  | 'Networking'
  | 'Interface'
  | 'ERC'
  | 'Meta'
  | 'Informational'
  | 'Unknown'

export interface Eip {
  id: number
  title: string
  description: string
  authors: string
  status: EipStatus
  /** Raw "type" from the frontmatter, e.g. "Standards Track", "Meta", "Informational". */
  type: string
  /** Category for Standards Track proposals, otherwise mirrors the type. Drives node shape. */
  category: EipCategory
  created: string
  /** EIP numbers this proposal requires (outgoing graph edges). */
  requires: number[]
  /** Canonical page on eips.ethereum.org or ercs.ethereum.org. */
  url: string
  source: 'eip' | 'erc'
  /** Word count of the spec body; one input to the learning difficulty score. */
  specWords?: number
}

export interface EipDataset {
  generatedAt: string
  eips: Eip[]
}
