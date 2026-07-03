import { useMemo } from 'react'
import type { Eip, EipCategory, EipStatus } from '../types'
import type { Author } from '../lib/authors'
import { ALL_CATEGORIES, ALL_STATUSES, CATEGORY_GLYPHS, STATUS_COLORS } from '../lib/graphStyle'
import './AuthorPanel.css'

export interface AuthorPanelProps {
  author: Author | null
  eips: Eip[]
  onSelectProposal: (id: number) => void
}

export default function AuthorPanel({ author, eips, onSelectProposal }: AuthorPanelProps) {
  const byId = useMemo(() => new Map(eips.map((e) => [e.id, e])), [eips])

  const contributions = useMemo(() => {
    if (!author) return []
    const list: Eip[] = []
    for (const id of author.proposalIds) {
      const eip = byId.get(id)
      if (eip) list.push(eip)
    }
    // Newest first; created is ISO "YYYY-MM-DD" so string order is date order.
    return list.sort((a, b) => b.created.localeCompare(a.created) || b.id - a.id)
  }, [author, byId])

  const { statusCounts, categoryCounts } = useMemo(() => {
    const statusCounts = new Map<EipStatus, number>()
    const categoryCounts = new Map<EipCategory, number>()
    for (const eip of contributions) {
      statusCounts.set(eip.status, (statusCounts.get(eip.status) ?? 0) + 1)
      categoryCounts.set(eip.category, (categoryCounts.get(eip.category) ?? 0) + 1)
    }
    return { statusCounts, categoryCounts }
  }, [contributions])

  if (!author) {
    return (
      <div className="ap ap-empty">
        <span className="ap-empty-glyph" aria-hidden="true">
          ◈
        </span>
        <h2>No contributor selected</h2>
        <p>Click a node in the authors graph, or search for a contributor above.</p>
      </div>
    )
  }

  const count = author.proposalIds.length

  return (
    <div className="ap">
      <header className="ap-head">
        <h2 className="ap-name">{author.name}</h2>
        {author.handle && (
          <a
            className="ap-handle"
            href={`https://github.com/${author.handle}`}
            target="_blank"
            rel="noopener noreferrer"
          >
            @{author.handle} ↗
          </a>
        )}
        <div className="ap-count">
          {count} {count === 1 ? 'contribution' : 'contributions'}
        </div>
      </header>

      <section className="ap-breakdown">
        <div className="ap-chip-group">
          <span className="ap-chip-label">Status</span>
          <span className="ap-chips">
            {ALL_STATUSES.filter((status) => statusCounts.has(status)).map((status) => (
              <span key={status} className="ap-chip">
                <span className="ap-chip-dot" style={{ background: STATUS_COLORS[status] }} />
                {status}
                <span className="ap-chip-count">{statusCounts.get(status)}</span>
              </span>
            ))}
          </span>
        </div>
        <div className="ap-chip-group">
          <span className="ap-chip-label">Category</span>
          <span className="ap-chips">
            {ALL_CATEGORIES.filter((category) => categoryCounts.has(category)).map((category) => (
              <span key={category} className="ap-chip">
                <span className="ap-chip-glyph" aria-hidden="true">
                  {CATEGORY_GLYPHS[category]}
                </span>
                {category}
                <span className="ap-chip-count">{categoryCounts.get(category)}</span>
              </span>
            ))}
          </span>
        </div>
      </section>

      <h3 className="ap-list-head">Contributions</h3>
      <ul className="ap-list">
        {contributions.map((eip) => (
          <li key={eip.id}>
            <button
              type="button"
              className="ap-row"
              title={eip.title}
              onClick={() => onSelectProposal(eip.id)}
            >
              <span className="ap-row-designation">
                {eip.source === 'erc' ? 'ERC' : 'EIP'}-{eip.id}
              </span>
              <span className="ap-row-title">{eip.title}</span>
              <span className="ap-row-dot" style={{ background: STATUS_COLORS[eip.status] }} />
              <span className="ap-row-status">{eip.status}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
