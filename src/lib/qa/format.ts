/** Markdown and HTML composition helpers shared by all answerers. */

import type { Eip } from '../../types'
import type { AuthorRef } from '../authors'

/** Canonical clickable reference form, chosen by the proposal's source repo. */
export function designation(eip: Eip): string {
  return `${eip.source === 'erc' ? 'ERC' : 'EIP'}-${eip.id}`
}

/** Reference for a possibly-unknown id: falls back to the EIP form. */
export function refById(id: number, byId: Map<number, Eip>): string {
  const eip = byId.get(id)
  return eip ? designation(eip) : `EIP-${id}`
}

/** Reference plus title, e.g. "EIP-1559 (Fee market change for ETH 1.0 chain)". */
export function inlineRef(id: number, byId: Map<number, Eip>): string {
  const eip = byId.get(id)
  return eip ? `${designation(eip)} (${escapeMd(eip.title)})` : `EIP-${id}`
}

/** Backslash-escapes markdown punctuation in dataset strings used as prose. */
export function escapeMd(text: string): string {
  return text.replace(/([\\`*_[\]<>|~])/g, '\\$1')
}

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&':
        return '&amp;'
      case '<':
        return '&lt;'
      case '>':
        return '&gt;'
      case '"':
        return '&quot;'
      default:
        return '&#39;'
    }
  })
}

/** Inline HTML anchor the panel turns into an author click target. */
export function authorAnchor(ref: AuthorRef): string {
  const label =
    ref.handle && ref.name !== `@${ref.handle}` ? `${ref.name} (@${ref.handle})` : ref.name
  return `<a data-author-key="${escapeHtml(ref.key)}">${escapeHtml(label)}</a>`
}

/** "a Standards Track proposal in the Core category" / "a Meta proposal". */
export function typePhrase(eip: Eip): string {
  return eip.type === 'Standards Track' && eip.category !== 'Unknown'
    ? `a Standards Track proposal in the ${eip.category} category`
    : `a ${eip.type} proposal`
}

/** One-line italic metadata summary shown under section headings. */
export function metaLine(eip: Eip): string {
  const kind =
    eip.type === 'Standards Track' && eip.category !== 'Unknown'
      ? `${eip.type} · ${eip.category}`
      : eip.type
  return `*${eip.status} · ${kind} · created ${eip.created}*`
}

/** "- **EIP-1559**: Fee market change for ETH 1.0 chain (Final)". */
export function proposalBullet(eip: Eip): string {
  return `- **${designation(eip)}**: ${escapeMd(eip.title)} (${eip.status})`
}

export function joinAnd(items: string[]): string {
  if (items.length <= 1) return items.join('')
  if (items.length === 2) return `${items[0]} and ${items[1]}`
  return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`
}

export function plural(count: number, singular: string, pluralForm?: string): string {
  return count === 1 ? singular : (pluralForm ?? `${singular}s`)
}
