import { useEffect, useMemo, useRef, useState } from 'react'
import type { Eip, EipCategory, EipDataset, EipStatus } from './types'
import { buildRequiredBy, loadEips, loadedDatasetTimestamp } from './lib/data'
import { initSearchIndex } from './lib/search'
import { buildAuthorIndex } from './lib/authors'
import { ALL_CATEGORIES, ALL_STATUSES } from './lib/graphStyle'
import GraphView from './components/GraphView'
import AuthorGraphView from './components/AuthorGraphView'
import FilterPanel from './components/FilterPanel'
import SearchBar from './components/SearchBar'
import DetailPanel from './components/DetailPanel'
import AuthorPanel from './components/AuthorPanel'
import AskPanel from './components/AskPanel'

type ViewMode = 'proposals' | 'authors'

const MIN_CONTRIBUTION_CHOICES = [1, 2, 3, 5, 10]

const PANEL_WIDTH_KEY = 'epge:panel-width'
const PANEL_MIN_WIDTH = 320
const PANEL_MAX_WIDTH = 820
const DATA_CHECK_INTERVAL_MS = 60 * 60 * 1000

function storedPanelWidth(): number {
  try {
    const stored = Number(localStorage.getItem(PANEL_WIDTH_KEY))
    if (Number.isFinite(stored) && stored > 0) {
      return Math.min(PANEL_MAX_WIDTH, Math.max(PANEL_MIN_WIDTH, stored))
    }
  } catch {
    // Storage unavailable; use the default.
  }
  return 400
}

export default function App() {
  const [eips, setEips] = useState<Eip[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [mode, setMode] = useState<ViewMode>('proposals')

  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [selectedAuthorKey, setSelectedAuthorKey] = useState<string | null>(null)
  // Bumped on every selection so re-selecting the same item still re-centers the graph.
  const [selectionNonce, setSelectionNonce] = useState(0)

  const [activeStatuses, setActiveStatuses] = useState<Set<EipStatus>>(() => new Set(ALL_STATUSES))
  const [activeCategories, setActiveCategories] = useState<Set<EipCategory>>(
    () => new Set(ALL_CATEGORIES),
  )
  const [hideIsolated, setHideIsolated] = useState(true)
  const [minContributions, setMinContributions] = useState(2)

  const [highlightIds, setHighlightIds] = useState<Set<number>>(() => new Set())
  const [highlightAuthorKeys, setHighlightAuthorKeys] = useState<Set<string>>(() => new Set())

  const [panelOpen, setPanelOpen] = useState(true)
  const [panelWidth, setPanelWidth] = useState(storedPanelWidth)
  const [panelDragging, setPanelDragging] = useState(false)
  const panelDragRef = useRef<{ startX: number; startWidth: number; moved: boolean } | null>(null)
  const suppressHandleClickRef = useRef(false)
  const [rightTab, setRightTab] = useState<'details' | 'ask'>('ask')
  const [dataUpdateReady, setDataUpdateReady] = useState(false)

  // Once the Authors view has been visited it stays mounted (hidden via
  // display:none), so mode switches keep each graph's layout, pan, and zoom
  // instead of destroying and re-laying-out the cytoscape instance.
  const [authorsVisited, setAuthorsVisited] = useState(false)
  useEffect(() => {
    if (mode === 'authors') setAuthorsVisited(true)
  }, [mode])

  useEffect(() => {
    let cancelled = false
    loadEips()
      .then((data) => {
        if (cancelled) return
        initSearchIndex(data)
        setEips(data)
      })
      .catch((err) => {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : String(err))
      })
    return () => {
      cancelled = true
    }
  }, [])

  const requiredBy = useMemo(
    () => (eips ? buildRequiredBy(eips) : new Map<number, number[]>()),
    [eips],
  )

  const authorIndex = useMemo(() => (eips ? buildAuthorIndex(eips) : null), [eips])

  const visibleIds = useMemo(() => {
    const ids = new Set<number>()
    if (!eips) return ids
    for (const eip of eips) {
      if (!activeStatuses.has(eip.status)) continue
      if (!activeCategories.has(eip.category)) continue
      if (hideIsolated && eip.requires.length === 0 && !requiredBy.has(eip.id)) continue
      ids.add(eip.id)
    }
    return ids
  }, [eips, activeStatuses, activeCategories, hideIsolated, requiredBy])

  const edgeCount = useMemo(() => {
    if (!eips) return 0
    let count = 0
    for (const eip of eips) {
      if (!visibleIds.has(eip.id)) continue
      for (const req of eip.requires) {
        if (visibleIds.has(req)) count += 1
      }
    }
    return count
  }, [eips, visibleIds])

  const selected = useMemo(
    () => (eips && selectedId !== null ? (eips.find((e) => e.id === selectedId) ?? null) : null),
    [eips, selectedId],
  )

  const selectedAuthor = useMemo(
    () =>
      authorIndex && selectedAuthorKey !== null
        ? (authorIndex.byKey.get(selectedAuthorKey) ?? null)
        : null,
    [authorIndex, selectedAuthorKey],
  )

  const visibleAuthors = useMemo(
    () =>
      authorIndex
        ? authorIndex.authors.filter((a) => a.proposalIds.length >= minContributions)
        : [],
    [authorIndex, minContributions],
  )

  // Selections that originate from a canvas tap must not reopen a deliberately
  // collapsed panel or steal the Ask tab; search- and link-driven selections
  // still force the details panel open.
  const handleSelectProposal = (id: number | null, origin?: 'tap') => {
    setSelectedId(id)
    setSelectionNonce((n) => n + 1)
    if (id !== null) {
      setMode('proposals')
      if (origin !== 'tap') {
        setRightTab('details')
        setPanelOpen(true)
      }
    }
  }

  const handleSelectAuthor = (key: string | null, origin?: 'tap') => {
    setSelectedAuthorKey(key)
    setSelectionNonce((n) => n + 1)
    if (key !== null) {
      setMode('authors')
      if (origin !== 'tap') {
        setRightTab('details')
        setPanelOpen(true)
      }
    }
  }

  const handleHighlight = (ids: number[]) => {
    // Skip content-identical updates so debounced search callbacks do not
    // re-render the whole app with an equal-but-new Set.
    setHighlightIds((prev) => {
      if (prev.size === ids.length && ids.every((id) => prev.has(id))) return prev
      return new Set(ids)
    })
  }

  const handleHighlightAuthors = (keys: string[]) => {
    setHighlightAuthorKeys((prev) => {
      if (prev.size === keys.length && keys.every((key) => prev.has(key))) return prev
      return new Set(keys)
    })
  }

  // Drag the panel handle to resize; a plain click still collapses/expands.
  useEffect(() => {
    if (!panelDragging) return
    const onMove = (e: MouseEvent) => {
      const drag = panelDragRef.current
      if (!drag) return
      const delta = drag.startX - e.clientX
      if (Math.abs(delta) > 4) drag.moved = true
      setPanelWidth(Math.min(PANEL_MAX_WIDTH, Math.max(PANEL_MIN_WIDTH, drag.startWidth + delta)))
    }
    const onUp = () => {
      const drag = panelDragRef.current
      panelDragRef.current = null
      setPanelDragging(false)
      if (drag && !drag.moved) setPanelOpen(false)
      // The click event that follows this mouseup must not re-toggle the panel.
      suppressHandleClickRef.current = true
      window.setTimeout(() => {
        suppressHandleClickRef.current = false
      }, 0)
    }
    document.body.style.userSelect = 'none'
    document.body.style.cursor = 'col-resize'
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      document.body.style.userSelect = ''
      document.body.style.cursor = ''
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [panelDragging])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        localStorage.setItem(PANEL_WIDTH_KEY, String(panelWidth))
      } catch {
        // Storage unavailable; the width just will not persist.
      }
    }, 250)
    return () => window.clearTimeout(timer)
  }, [panelWidth])

  // Hourly check for a newer dataset (the dev/preview server refreshes it every 24 hours).
  useEffect(() => {
    if (!eips) return
    let cancelled = false
    const check = async () => {
      try {
        const res = await fetch('/data/eips.json', { cache: 'no-store' })
        if (!res.ok) return
        const dataset = (await res.json()) as EipDataset
        const current = loadedDatasetTimestamp()
        if (!cancelled && current !== null && dataset.generatedAt !== current) {
          setDataUpdateReady(true)
        }
      } catch {
        // Server unreachable right now; try again on the next tick.
      }
    }
    const timer = window.setInterval(check, DATA_CHECK_INTERVAL_MS)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [eips])

  if (loadError) {
    return (
      <div className="app-message">
        <h1>EPGE</h1>
        <p className="app-message-error">{loadError}</p>
        <p>
          Generate the dataset first with <code>npm run data</code>, then reload this page.
        </p>
      </div>
    )
  }

  if (!eips || !authorIndex) {
    return (
      <div className="app-message">
        <h1>EPGE</h1>
        <p>Loading proposals...</p>
      </div>
    )
  }

  const detailsAvailable = mode === 'proposals' ? selected !== null : selectedAuthor !== null
  const effectiveTab = rightTab === 'details' && !detailsAvailable ? 'ask' : rightTab

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="app-title">
          <h1>EPGE</h1>
          <span className="app-subtitle">Ethereum Proposal Graph Explorer</span>
        </div>
        <div className="mode-toggle">
          <button
            type="button"
            className={mode === 'proposals' ? 'mode-btn active' : 'mode-btn'}
            onClick={() => setMode('proposals')}
          >
            Proposals
          </button>
          <button
            type="button"
            className={mode === 'authors' ? 'mode-btn active' : 'mode-btn'}
            onClick={() => setMode('authors')}
          >
            Authors
          </button>
        </div>
        <div className="app-search">
          <SearchBar
            mode={mode}
            eips={eips}
            authors={authorIndex.authors}
            onHighlight={handleHighlight}
            onSelect={handleSelectProposal}
            onHighlightAuthors={handleHighlightAuthors}
            onSelectAuthor={handleSelectAuthor}
          />
        </div>
        <div className="app-stats">
          {dataUpdateReady && (
            <button
              type="button"
              className="data-update-pill"
              onClick={() => window.location.reload()}
              title="A newer dataset was generated. Reload to explore it."
            >
              New proposals available · Reload
            </button>
          )}
          {mode === 'proposals'
            ? `${eips.length} proposals · ${visibleIds.size} shown · ${edgeCount} relations`
            : `${authorIndex.authors.length} contributors · ${visibleAuthors.length} shown`}
        </div>
      </header>
      <div className="app-body">
        <aside className="app-sidebar">
          {mode === 'proposals' ? (
            <FilterPanel
              eips={eips}
              activeStatuses={activeStatuses}
              activeCategories={activeCategories}
              hideIsolated={hideIsolated}
              onStatusesChange={setActiveStatuses}
              onCategoriesChange={setActiveCategories}
              onHideIsolatedChange={setHideIsolated}
            />
          ) : (
            <div className="author-controls">
              <h3 className="author-controls-head">Contributors</h3>
              <p className="author-controls-text">
                Each node is an author, sized by contribution count. Edges connect co-authors.
              </p>
              <label className="author-controls-row">
                <span>Minimum proposals</span>
                <select
                  value={minContributions}
                  onChange={(e) => setMinContributions(Number(e.target.value))}
                >
                  {MIN_CONTRIBUTION_CHOICES.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
              <h3 className="author-controls-head">Top contributors</h3>
              <ul className="author-top-list">
                {authorIndex.authors.slice(0, 10).map((author) => (
                  <li key={author.key}>
                    <button
                      type="button"
                      className={
                        author.key === selectedAuthorKey
                          ? 'author-top-btn active'
                          : 'author-top-btn'
                      }
                      onClick={() => handleSelectAuthor(author.key)}
                    >
                      <span className="author-top-name">{author.name}</span>
                      <span className="author-top-count">{author.proposalIds.length}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </aside>
        <main className="app-graph">
          <div
            className="graph-slot"
            style={mode === 'proposals' ? undefined : { display: 'none' }}
          >
            <GraphView
              eips={eips}
              visibleIds={visibleIds}
              selectedId={selectedId}
              selectionNonce={selectionNonce}
              highlightIds={highlightIds}
              onSelect={handleSelectProposal}
            />
          </div>
          {authorsVisited && (
            <div
              className="graph-slot"
              style={mode === 'authors' ? undefined : { display: 'none' }}
            >
              <AuthorGraphView
                authors={visibleAuthors}
                refsByEip={authorIndex.refsByEip}
                selectedKey={selectedAuthorKey}
                selectionNonce={selectionNonce}
                highlightKeys={highlightAuthorKeys}
                onSelect={handleSelectAuthor}
              />
            </div>
          )}
          <a
            className="app-signature"
            href="https://a16k.com"
            target="_blank"
            rel="noopener noreferrer"
            title="a16k.com"
          >
            Built by <strong>a16k labs</strong>
          </a>
        </main>
        <button
          type="button"
          className={panelOpen ? 'panel-handle open' : 'panel-handle'}
          onMouseDown={(e) => {
            if (!panelOpen) return
            e.preventDefault()
            panelDragRef.current = { startX: e.clientX, startWidth: panelWidth, moved: false }
            setPanelDragging(true)
          }}
          onClick={() => {
            if (suppressHandleClickRef.current) return
            setPanelOpen((open) => !open)
          }}
          aria-label={
            panelOpen ? 'Drag to resize the side panel, click to hide it' : 'Show side panel'
          }
          title={panelOpen ? 'Drag to resize · click to hide' : 'Show side panel'}
        >
          {panelOpen ? '⟩' : '⟨'}
        </button>
        <aside
          className={`app-right${panelOpen ? '' : ' collapsed'}${panelDragging ? ' dragging' : ''}`}
          style={{ width: panelOpen ? panelWidth : 0 }}
        >
          <div className="tab-bar">
            {detailsAvailable && (
              <button
                type="button"
                className={effectiveTab === 'details' ? 'tab active' : 'tab'}
                onClick={() => setRightTab('details')}
              >
                {mode === 'proposals' ? 'Details' : 'Author'}
              </button>
            )}
            <button
              type="button"
              className={effectiveTab === 'ask' ? 'tab active' : 'tab'}
              onClick={() => setRightTab('ask')}
            >
              Ask
            </button>
          </div>
          <div
            className="tab-content"
            style={effectiveTab === 'details' ? undefined : { display: 'none' }}
          >
            {mode === 'proposals'
              ? selected && (
                  <DetailPanel
                    eip={selected}
                    eips={eips}
                    requiredBy={requiredBy.get(selected.id) ?? []}
                    onSelect={handleSelectProposal}
                    onSelectAuthor={handleSelectAuthor}
                  />
                )
              : selectedAuthor && (
                  <AuthorPanel
                    author={selectedAuthor}
                    eips={eips}
                    onSelectProposal={handleSelectProposal}
                  />
                )}
          </div>
          <div
            className="tab-content"
            style={effectiveTab === 'ask' ? undefined : { display: 'none' }}
          >
            <AskPanel
              eips={eips}
              requiredBy={requiredBy}
              authorIndex={authorIndex}
              onSelect={handleSelectProposal}
              onSelectAuthor={handleSelectAuthor}
            />
          </div>
        </aside>
      </div>
    </div>
  )
}
