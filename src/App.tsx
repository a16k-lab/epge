import { useEffect, useMemo, useRef, useState } from 'react'
import type { Eip, EipCategory, EipDataset, EipStatus } from './types'
import { buildRequiredBy, loadEips, loadedDatasetTimestamp } from './lib/data'
import { initSearchIndex } from './lib/search'
import { buildAuthorIndex } from './lib/authors'
import {
  ALL_DIFFICULTY_LEVELS,
  DIFFICULTY_COLORS,
  DIFFICULTY_LABELS,
  LEARNING_TRACKS,
  buildLearningIndex,
  type DifficultyLevel,
} from './lib/learning'
import { ALL_CATEGORIES, ALL_STATUSES } from './lib/graphStyle'
import { useReadIds } from './lib/progress'
import GraphView from './components/GraphView'
import AuthorGraphView from './components/AuthorGraphView'
import LearnGraphView from './components/LearnGraphView'
import FilterPanel from './components/FilterPanel'
import SearchBar from './components/SearchBar'
import DetailPanel from './components/DetailPanel'
import AuthorPanel from './components/AuthorPanel'
import LearnPanel from './components/LearnPanel'
import AskPanel from './components/AskPanel'

type ViewMode = 'proposals' | 'authors' | 'learn'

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
  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(null)
  // Bumped on every selection so re-selecting the same item still re-centers the graph.
  const [selectionNonce, setSelectionNonce] = useState(0)

  const [activeStatuses, setActiveStatuses] = useState<Set<EipStatus>>(() => new Set(ALL_STATUSES))
  const [activeCategories, setActiveCategories] = useState<Set<EipCategory>>(
    () => new Set(ALL_CATEGORIES),
  )
  const [hideIsolated, setHideIsolated] = useState(true)
  const [minContributions, setMinContributions] = useState(2)

  const [learnLayout, setLearnLayout] = useState<'difficulty' | 'timeline'>('difficulty')
  const [activeLevels, setActiveLevels] = useState<Set<DifficultyLevel>>(
    () => new Set(ALL_DIFFICULTY_LEVELS),
  )

  const [highlightIds, setHighlightIds] = useState<Set<number>>(() => new Set())
  const [highlightAuthorKeys, setHighlightAuthorKeys] = useState<Set<string>>(() => new Set())

  const readIds = useReadIds()

  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [panelOpen, setPanelOpen] = useState(true)
  const [panelWidth, setPanelWidth] = useState(storedPanelWidth)
  const [panelDragging, setPanelDragging] = useState(false)
  const panelDragRef = useRef<{ startX: number; startWidth: number; moved: boolean } | null>(null)
  const suppressHandleClickRef = useRef(false)
  const [rightTab, setRightTab] = useState<'details' | 'ask'>('ask')
  const [dataUpdateReady, setDataUpdateReady] = useState(false)

  // Each secondary graph mounts on first visit and then stays mounted (hidden
  // via display:none), so mode switches keep each cytoscape instance's layout,
  // pan, and zoom instead of destroying and re-laying-out.
  const [authorsVisited, setAuthorsVisited] = useState(false)
  const [learnVisited, setLearnVisited] = useState(false)
  useEffect(() => {
    if (mode === 'authors') setAuthorsVisited(true)
    if (mode === 'learn') setLearnVisited(true)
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

  const eipById = useMemo(
    () => (eips ? new Map(eips.map((e) => [e.id, e])) : new Map<number, Eip>()),
    [eips],
  )

  const requiredBy = useMemo(
    () => (eips ? buildRequiredBy(eips) : new Map<number, number[]>()),
    [eips],
  )

  const authorIndex = useMemo(() => (eips ? buildAuthorIndex(eips) : null), [eips])

  const learningIndex = useMemo(() => (eips ? buildLearningIndex(eips) : null), [eips])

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

  // Proposals that participate in the requires graph: the candidate nodes for
  // the learning tree (isolated proposals have no prerequisite structure).
  const learnConnectedIds = useMemo(() => {
    const ids = new Set<number>()
    if (!eips) return ids
    for (const eip of eips) {
      if (eip.requires.some((r) => eipById.has(r) && r !== eip.id) || requiredBy.has(eip.id)) {
        ids.add(eip.id)
      }
    }
    return ids
  }, [eips, eipById, requiredBy])

  const levelCounts = useMemo(() => {
    const counts = new Map<DifficultyLevel, number>()
    if (!learningIndex) return counts
    for (const id of learnConnectedIds) {
      const level = learningIndex.byId.get(id)?.level
      if (level) counts.set(level, (counts.get(level) ?? 0) + 1)
    }
    return counts
  }, [learningIndex, learnConnectedIds])

  const selected = useMemo(
    () => (eips && selectedId !== null ? (eipById.get(selectedId) ?? null) : null),
    [eips, selectedId, eipById],
  )

  const selectedAuthor = useMemo(
    () =>
      authorIndex && selectedAuthorKey !== null
        ? (authorIndex.byKey.get(selectedAuthorKey) ?? null)
        : null,
    [authorIndex, selectedAuthorKey],
  )

  const selectedTrack = useMemo(
    () => (selectedTrackId ? (LEARNING_TRACKS.find((t) => t.id === selectedTrackId) ?? null) : null),
    [selectedTrackId],
  )

  const visibleAuthors = useMemo(
    () =>
      authorIndex
        ? authorIndex.authors.filter((a) => a.proposalIds.length >= minContributions)
        : [],
    [authorIndex, minContributions],
  )

  // Reading path shown on the tree and in the learn panel: a track's curated
  // steps when a track is active, otherwise the computed prerequisites-first
  // order ending at the focused proposal.
  const learnPath = useMemo(() => {
    if (!learningIndex) return []
    if (selectedTrack) return selectedTrack.steps.filter((id) => eipById.has(id))
    if (selectedId !== null && eipById.has(selectedId)) return learningIndex.pathTo(selectedId)
    return []
  }, [learningIndex, selectedTrack, selectedId, eipById])

  const handleSelectProposal = (id: number | null, origin?: 'tap') => {
    setSelectedId(id)
    setSelectionNonce((n) => n + 1)
    if (id !== null) {
      // Stay in the learning view when a selection happens there; only jump to
      // the proposals graph when the selection came from another domain.
      if (mode !== 'learn') setMode('proposals')
      // A manual node/step selection clears any active guided track; tracks are
      // (re)activated only through handleSelectTrack.
      setSelectedTrackId(null)
      // Always surface the details/path panel for the selection rather than
      // leaving the user on Ask. A canvas tap still respects a deliberately
      // collapsed panel (it only switches the tab); search/link selections
      // also reopen a collapsed panel.
      setRightTab('details')
      if (origin !== 'tap') setPanelOpen(true)
    }
  }

  // Opens the actual proposal in the spec reader (Proposals mode, Details tab),
  // e.g. from a step in a learning path: "go into the proposal itself".
  const openProposalSpec = (id: number) => {
    setSelectedId(id)
    setSelectionNonce((n) => n + 1)
    setSelectedTrackId(null)
    setMode('proposals')
    setRightTab('details')
    setPanelOpen(true)
  }

  const handleSelectAuthor = (key: string | null, origin?: 'tap') => {
    setSelectedAuthorKey(key)
    setSelectionNonce((n) => n + 1)
    if (key !== null) {
      setMode('authors')
      // Surface the Author panel for the selection instead of leaving the user
      // on Ask; a canvas tap only switches the tab, other selections also
      // reopen a collapsed panel.
      setRightTab('details')
      if (origin !== 'tap') setPanelOpen(true)
    }
  }

  const handleSelectTrack = (trackId: string) => {
    const track = LEARNING_TRACKS.find((t) => t.id === trackId)
    if (!track) return
    const steps = track.steps.filter((id) => eipById.has(id))
    setSelectedTrackId(trackId)
    setSelectedId(steps.length > 0 ? steps[steps.length - 1] : null)
    setSelectionNonce((n) => n + 1)
    setMode('learn')
    setLearnVisited(true)
    setRightTab('details')
    setPanelOpen(true)
    handleHighlight(steps)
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

  const toggleLevel = (level: DifficultyLevel) => {
    setActiveLevels((prev) => {
      const next = new Set(prev)
      if (next.has(level)) next.delete(level)
      else next.add(level)
      return next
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
        <img src="/logo.png" alt="EPGE Logo" className="app-logo" />
        <h1>EPGE</h1>
        <p className="app-message-error">{loadError}</p>
        <p>
          Generate the dataset first with <code>npm run data</code>, then reload this page.
        </p>
      </div>
    )
  }

  if (!eips || !authorIndex || !learningIndex) {
    return (
      <div className="app-message">
        <img src="/logo.png" alt="EPGE Logo" className="app-logo" />
        <h1>EPGE</h1>
        <p>Loading proposals...</p>
      </div>
    )
  }

  const detailsAvailable =
    mode === 'proposals'
      ? selected !== null
      : mode === 'authors'
        ? selectedAuthor !== null
        : selected !== null || selectedTrack !== null
  const effectiveTab = rightTab === 'details' && !detailsAvailable ? 'ask' : rightTab
  const detailsLabel = mode === 'authors' ? 'Author' : mode === 'learn' ? 'Path' : 'Details'

  const stats =
    mode === 'proposals'
      ? `${eips.length} proposals · ${visibleIds.size} shown · ${edgeCount} relations`
      : mode === 'authors'
        ? `${authorIndex.authors.length} contributors · ${visibleAuthors.length} shown`
        : `${learnConnectedIds.size} learnable proposals · sorted by ${learnLayout}`

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="app-title">
          <img src="/logo.png" alt="EPGE Logo" className="app-header-logo" />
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
          <button
            type="button"
            className={mode === 'learn' ? 'mode-btn active' : 'mode-btn'}
            onClick={() => setMode('learn')}
          >
            Learn
          </button>
        </div>
        <div className="app-search">
          <SearchBar
            mode={mode === 'learn' ? 'proposals' : mode}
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
          {stats}
        </div>
      </header>
      <div className="app-body">
        <aside className={sidebarOpen ? 'app-sidebar' : 'app-sidebar collapsed'}>
          {mode === 'proposals' && (
            <FilterPanel
              eips={eips}
              activeStatuses={activeStatuses}
              activeCategories={activeCategories}
              hideIsolated={hideIsolated}
              onStatusesChange={setActiveStatuses}
              onCategoriesChange={setActiveCategories}
              onHideIsolatedChange={setHideIsolated}
            />
          )}
          {mode === 'authors' && (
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
          {mode === 'learn' && (
            <div className="learn-controls">
              <h3 className="learn-controls-head">Learning tree</h3>
              <p className="learn-controls-text">
                Proposals arranged by prerequisites, top to bottom. Colored by how hard they are to
                learn. Pick any node to see a prerequisites-first reading path.
              </p>
              <div className="learn-arrange">
                <span className="learn-arrange-label">Arrange by</span>
                <div className="learn-seg">
                  <button
                    type="button"
                    className={learnLayout === 'difficulty' ? 'learn-seg-btn active' : 'learn-seg-btn'}
                    onClick={() => setLearnLayout('difficulty')}
                  >
                    Difficulty
                  </button>
                  <button
                    type="button"
                    className={learnLayout === 'timeline' ? 'learn-seg-btn active' : 'learn-seg-btn'}
                    onClick={() => setLearnLayout('timeline')}
                  >
                    Timeline
                  </button>
                </div>
              </div>
              <h3 className="learn-controls-head">Difficulty</h3>
              <ul className="learn-level-list">
                {ALL_DIFFICULTY_LEVELS.filter((level) => (levelCounts.get(level) ?? 0) > 0).map(
                  (level) => (
                    <li key={level}>
                      <label className="learn-level-row">
                        <input
                          type="checkbox"
                          checked={activeLevels.has(level)}
                          onChange={() => toggleLevel(level)}
                        />
                        <span
                          className="learn-level-dot"
                          style={{ background: DIFFICULTY_COLORS[level] }}
                        />
                        <span className="learn-level-name">{DIFFICULTY_LABELS[level]}</span>
                        <span className="learn-level-count">{levelCounts.get(level)}</span>
                      </label>
                    </li>
                  ),
                )}
              </ul>
              <h3 className="learn-controls-head">Guided tracks</h3>
              <ul className="learn-track-list">
                {LEARNING_TRACKS.map((track) => (
                  <li key={track.id}>
                    <button
                      type="button"
                      className={
                        track.id === selectedTrackId ? 'learn-track-btn active' : 'learn-track-btn'
                      }
                      onClick={() => handleSelectTrack(track.id)}
                    >
                      <span className="learn-track-title">{track.title}</span>
                      <span className="learn-track-desc">{track.description}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </aside>
        <button
          type="button"
          className="sidebar-handle"
          onClick={() => setSidebarOpen((open) => !open)}
          aria-label={sidebarOpen ? 'Hide the controls panel' : 'Show the controls panel'}
          title={sidebarOpen ? 'Hide controls' : 'Show controls'}
        >
          {sidebarOpen ? '⟨' : '⟩'}
        </button>
        <main className="app-graph">
          <div
            className="graph-slot"
            style={mode === 'proposals' ? undefined : { display: 'none' }}
          >
            <GraphView
              eips={eips}
              visibleIds={visibleIds}
              active={mode === 'proposals'}
              selectedId={selectedId}
              selectionNonce={selectionNonce}
              highlightIds={highlightIds}
              readIds={readIds}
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
          {learnVisited && (
            <div className="graph-slot" style={mode === 'learn' ? undefined : { display: 'none' }}>
              <LearnGraphView
                eips={eips}
                learningIndex={learningIndex}
                connectedIds={learnConnectedIds}
                activeLevels={activeLevels}
                layout={learnLayout}
                active={mode === 'learn'}
                selectedId={selectedId}
                selectionNonce={selectionNonce}
                highlightIds={highlightIds}
                readIds={readIds}
                pathIds={learnPath}
                onSelect={handleSelectProposal}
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
                {detailsLabel}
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
            {mode === 'proposals' &&
              selected && (
                <DetailPanel
                  eip={selected}
                  eips={eips}
                  requiredBy={requiredBy.get(selected.id) ?? []}
                  onSelect={handleSelectProposal}
                  onSelectAuthor={handleSelectAuthor}
                />
              )}
            {mode === 'authors' &&
              selectedAuthor && (
                <AuthorPanel
                  author={selectedAuthor}
                  eips={eips}
                  onSelectProposal={handleSelectProposal}
                />
              )}
            {mode === 'learn' && (selected || selectedTrack) && (
              <LearnPanel
                eip={selected}
                eips={eips}
                learningIndex={learningIndex}
                path={learnPath}
                track={selectedTrack}
                onSelect={(id) => handleSelectProposal(id)}
                onOpenProposal={openProposalSpec}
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
              learningIndex={learningIndex}
              onSelect={handleSelectProposal}
              onSelectAuthor={handleSelectAuthor}
            />
          </div>
        </aside>
      </div>
    </div>
  )
}
