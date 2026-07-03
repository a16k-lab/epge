import { useMemo } from 'react'
import type { Eip, EipCategory, EipStatus } from '../types'
import {
  ALL_CATEGORIES,
  ALL_STATUSES,
  CATEGORY_GLYPHS,
  STATUS_COLORS,
} from '../lib/graphStyle'
import { buildRequiredBy } from '../lib/data'
import './FilterPanel.css'

export interface FilterPanelProps {
  eips: Eip[]
  activeStatuses: Set<EipStatus>
  activeCategories: Set<EipCategory>
  hideIsolated: boolean
  onStatusesChange: (statuses: Set<EipStatus>) => void
  onCategoriesChange: (categories: Set<EipCategory>) => void
  onHideIsolatedChange: (hide: boolean) => void
}

export default function FilterPanel({
  eips,
  activeStatuses,
  activeCategories,
  hideIsolated,
  onStatusesChange,
  onCategoriesChange,
  onHideIsolatedChange,
}: FilterPanelProps) {
  const statusCounts = useMemo(() => {
    const counts = new Map<EipStatus, number>()
    for (const eip of eips) counts.set(eip.status, (counts.get(eip.status) ?? 0) + 1)
    return counts
  }, [eips])

  const categoryCounts = useMemo(() => {
    const counts = new Map<EipCategory, number>()
    for (const eip of eips) counts.set(eip.category, (counts.get(eip.category) ?? 0) + 1)
    return counts
  }, [eips])

  const isolatedCount = useMemo(() => {
    const requiredBy = buildRequiredBy(eips)
    let count = 0
    for (const eip of eips) {
      if (eip.requires.length === 0 && !requiredBy.has(eip.id)) count += 1
    }
    return count
  }, [eips])

  const toggleStatus = (status: EipStatus) => {
    const next = new Set(activeStatuses)
    if (next.has(status)) next.delete(status)
    else next.add(status)
    onStatusesChange(next)
  }

  const toggleCategory = (category: EipCategory) => {
    const next = new Set(activeCategories)
    if (next.has(category)) next.delete(category)
    else next.add(category)
    onCategoriesChange(next)
  }

  const reset = () => {
    onStatusesChange(new Set(ALL_STATUSES))
    onCategoriesChange(new Set(ALL_CATEGORIES))
    onHideIsolatedChange(true)
  }

  return (
    <div className="fp-root">
      <section className="fp-section">
        <header className="fp-header">
          <h2>Status</h2>
          <div className="fp-actions">
            <button type="button" onClick={() => onStatusesChange(new Set(ALL_STATUSES))}>
              all
            </button>
            <button type="button" onClick={() => onStatusesChange(new Set<EipStatus>())}>
              none
            </button>
          </div>
        </header>
        {ALL_STATUSES.map((status) => {
          const count = statusCounts.get(status) ?? 0
          if (count === 0) return null
          return (
            <label key={status} className="fp-row">
              <input
                type="checkbox"
                checked={activeStatuses.has(status)}
                onChange={() => toggleStatus(status)}
              />
              <span className="fp-dot" style={{ background: STATUS_COLORS[status] }} />
              <span className="fp-name">{status}</span>
              <span className="fp-count">{count}</span>
            </label>
          )
        })}
      </section>

      <section className="fp-section">
        <header className="fp-header">
          <h2>Type</h2>
          <div className="fp-actions">
            <button type="button" onClick={() => onCategoriesChange(new Set(ALL_CATEGORIES))}>
              all
            </button>
            <button type="button" onClick={() => onCategoriesChange(new Set<EipCategory>())}>
              none
            </button>
          </div>
        </header>
        {ALL_CATEGORIES.map((category) => {
          const count = categoryCounts.get(category) ?? 0
          if (count === 0) return null
          return (
            <label key={category} className="fp-row">
              <input
                type="checkbox"
                checked={activeCategories.has(category)}
                onChange={() => toggleCategory(category)}
              />
              <span className="fp-glyph">{CATEGORY_GLYPHS[category]}</span>
              <span className="fp-name">{category}</span>
              <span className="fp-count">{count}</span>
            </label>
          )
        })}
      </section>

      <label className="fp-row fp-isolated">
        <input
          type="checkbox"
          checked={hideIsolated}
          onChange={(event) => onHideIsolatedChange(event.target.checked)}
        />
        <span className="fp-name">Hide unconnected proposals</span>
        <span className="fp-count">{isolatedCount}</span>
      </label>

      <button type="button" className="btn-ghost fp-reset" onClick={reset}>
        Reset filters
      </button>
    </div>
  )
}
