import { useEffect, useMemo, useRef, useState } from 'react'
import cytoscape from 'cytoscape'
import fcose from 'cytoscape-fcose'
import type { Author, AuthorRef } from '../lib/authors'
import './AuthorGraphView.css'

cytoscape.use(fcose)

export interface AuthorGraphViewProps {
  /** Authors to render (already filtered by the minimum-contributions control). */
  authors: Author[]
  /** Parsed author list per proposal id; used to derive co-authorship edges. */
  refsByEip: Map<number, AuthorRef[]>
  selectedKey: string | null
  /** Bumped on every selection so re-selecting the same author still re-centers. */
  selectionNonce: number
  highlightKeys: Set<string>
  onSelect: (key: string | null, origin?: 'tap') => void
}

// Same wide tuning as the proposals graph: strong repulsion, long ideal edges,
// near-zero gravity, so co-authorship clusters spread instead of clumping.
// Disconnected components are separated by repulsion alone: fcose's component
// packing needs the cytoscape-layout-utilities extension, which hangs on a
// graph this large, so it is deliberately not used. "tile" still stacks
// zero-degree nodes into a grid with the tiling paddings below.
const LAYOUT_OPTIONS = {
  name: 'fcose',
  animate: false,
  quality: 'default',
  randomize: true,
  fit: true,
  padding: 30,
  nodeRepulsion: 50000,
  idealEdgeLength: 160,
  edgeElasticity: 0.2,
  gravity: 0.05,
  gravityRange: 12,
  nodeSeparation: 160,
  numIter: 2500,
  tile: true,
  tilingPaddingVertical: 18,
  tilingPaddingHorizontal: 18,
} as unknown as cytoscape.LayoutOptions

/** Fewer iterations for very large fresh layouts keep the blocking run shorter. */
function freshIterations(nodeCount: number): number {
  return nodeCount > 900 ? 1200 : 2500
}

// Incremental (randomize:false) runs only refine existing positions, so they
// need far fewer iterations than a fresh layout.
const INCREMENTAL_ITERATIONS = 600

// Single neutral node color: author identity carries no status/category data
// in this view, so color only distinguishes selection and highlight states.
const NODE_COLOR = '#7b8cba'

function accentColor(): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()
  return value || '#627eea'
}

function buildStylesheet(accent: string): cytoscape.StylesheetJson {
  return [
    {
      selector: 'node',
      style: {
        shape: 'ellipse',
        'background-color': NODE_COLOR,
        width: 'data(size)',
        height: 'data(size)',
        label: 'data(label)',
        'font-size': 10,
        color: '#dfe4ee',
        'text-outline-color': '#0b0e14',
        'text-outline-width': 2,
        'text-valign': 'center',
        'text-halign': 'center',
        'text-wrap': 'ellipsis',
        'text-max-width': '90px',
        'min-zoomed-font-size': 6,
        'border-width': 0,
      },
    },
    {
      selector: 'edge',
      style: {
        width: 'data(width)',
        // Haystack: straight undirected segments, much cheaper than bezier
        // for the dense co-authorship mesh at minimum contributions = 1.
        'curve-style': 'haystack',
        'haystack-radius': 0,
        'line-color': '#3a4358',
        opacity: 0.7,
      },
    },
    {
      selector: 'node.agv-hl',
      style: {
        'overlay-color': accent,
        'overlay-opacity': 0.35,
        'overlay-padding': 5,
      },
    },
    {
      selector: 'node.agv-neighbor',
      style: {
        'border-width': 2,
        'border-color': '#93a6cf',
      },
    },
    {
      selector: 'node.agv-selected',
      style: {
        'border-width': 3.5,
        'border-color': accent,
        'background-color': '#8fa2d4',
      },
    },
    {
      selector: 'edge.agv-active',
      style: {
        'line-color': '#5d6f9c',
        opacity: 1,
      },
    },
    {
      selector: '.agv-faded',
      style: {
        opacity: 0.15,
      },
    },
  ] as unknown as cytoscape.StylesheetJson
}

function nodeSize(proposalCount: number): number {
  return Math.round(Math.min(60, 14 + (Math.sqrt(proposalCount) - 1) * 5.2))
}

function edgeWidth(sharedProposals: number): number {
  return Math.min(3, 1 + (sharedProposals - 1) * 0.6)
}

function buildElements(
  authors: Author[],
  refsByEip: Map<number, AuthorRef[]>,
): cytoscape.ElementDefinition[] {
  const rendered = new Set(authors.map((a) => a.key))
  const nodes: cytoscape.ElementDefinition[] = authors.map((author) => ({
    group: 'nodes',
    data: {
      id: author.key,
      label: author.name,
      name: author.name,
      handle: author.handle,
      count: author.proposalIds.length,
      size: nodeSize(author.proposalIds.length),
    },
  }))
  // Undirected co-authorship: one edge per author pair, weighted by how many
  // proposals they share. Pair keys are order-independent for deduplication.
  const pairCounts = new Map<string, { a: string; b: string; count: number }>()
  for (const refs of refsByEip.values()) {
    const present = refs.filter((ref) => rendered.has(ref.key))
    for (let i = 0; i < present.length; i++) {
      for (let j = i + 1; j < present.length; j++) {
        const a = present[i].key
        const b = present[j].key
        const key = a < b ? `${a}\n${b}` : `${b}\n${a}`
        const entry = pairCounts.get(key)
        if (entry) entry.count += 1
        else pairCounts.set(key, { a, b, count: 1 })
      }
    }
  }
  const edges: cytoscape.ElementDefinition[] = []
  for (const [key, pair] of pairCounts) {
    edges.push({
      group: 'edges',
      data: {
        id: `e:${key}`,
        source: pair.a,
        target: pair.b,
        width: edgeWidth(pair.count),
      },
    })
  }
  return nodes.concat(edges)
}

function applySelection(cy: cytoscape.Core, selectedKey: string | null) {
  cy.batch(() => {
    cy.elements().removeClass('agv-selected agv-neighbor agv-faded agv-active')
    if (selectedKey === null) return
    const node = cy.getElementById(selectedKey)
    if (node.empty()) return
    const hood = node.closedNeighborhood()
    cy.elements().not(hood).addClass('agv-faded')
    node.addClass('agv-selected')
    hood.nodes().not(node).addClass('agv-neighbor')
    node.connectedEdges().addClass('agv-active')
  })
}

function applyHighlight(cy: cytoscape.Core, keys: Set<string>) {
  cy.batch(() => {
    cy.nodes('.agv-hl').removeClass('agv-hl')
    for (const key of keys) {
      const node = cy.getElementById(key)
      if (node.nonempty()) node.addClass('agv-hl')
    }
  })
}

export default function AuthorGraphView({
  authors,
  refsByEip,
  selectedKey,
  selectionNonce,
  highlightKeys,
  onSelect,
}: AuthorGraphViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const tooltipRef = useRef<HTMLDivElement | null>(null)
  const tipTitleRef = useRef<HTMLDivElement | null>(null)
  const tipSubRef = useRef<HTMLDivElement | null>(null)
  const hideTipRef = useRef<() => void>(() => {})
  const [cy, setCy] = useState<cytoscape.Core | null>(null)
  const [layoutBusy, setLayoutBusy] = useState(false)
  const layoutTimerRef = useRef<number | null>(null)

  // fcose runs synchronously on the main thread; deferring the run slightly
  // lets the busy overlay paint first so the freeze is at least signposted.
  const scheduleLayout = (instance: cytoscape.Core, options: cytoscape.LayoutOptions) => {
    if (layoutTimerRef.current !== null) window.clearTimeout(layoutTimerRef.current)
    setLayoutBusy(true)
    layoutTimerRef.current = window.setTimeout(() => {
      layoutTimerRef.current = null
      if (!instance.destroyed() && instance.nodes().length > 0) instance.layout(options).run()
      setLayoutBusy(false)
    }, 50)
  }

  const renderedKeyRef = useRef('')
  const renderedRefsRef = useRef<Map<number, AuthorRef[]> | null>(null)
  // Key of the last selection made by tapping a node, so external selections
  // (e.g. from search or the sidebar) can be told apart and centered on.
  const tapSelectRef = useRef<string | null>(null)

  const onSelectRef = useRef(onSelect)
  const selectedKeyRef = useRef(selectedKey)
  const highlightKeysRef = useRef(highlightKeys)
  useEffect(() => {
    onSelectRef.current = onSelect
    selectedKeyRef.current = selectedKey
    highlightKeysRef.current = highlightKeys
  })

  const renderedKeys = useMemo(() => new Set(authors.map((a) => a.key)), [authors])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const instance = cytoscape({
      container,
      elements: [],
      style: buildStylesheet(accentColor()),
      wheelSensitivity: 0.25,
      minZoom: 0.08,
      maxZoom: 4,
      boxSelectionEnabled: false,
      autounselectify: true,
      hideEdgesOnViewport: true,
    })

    instance.on('tap', 'node', (evt) => {
      const key = evt.target.id()
      tapSelectRef.current = key
      onSelectRef.current(key, 'tap')
    })
    instance.on('tap', (evt) => {
      if (evt.target === instance) onSelectRef.current(null, 'tap')
    })

    const hideTip = () => {
      if (tooltipRef.current) tooltipRef.current.style.display = 'none'
    }
    hideTipRef.current = hideTip
    const moveTip = (evt: cytoscape.EventObject) => {
      const tip = tooltipRef.current
      if (!tip) return
      const pos = evt.renderedPosition
      if (!pos) return
      let x = pos.x + 14
      let y = pos.y + 16
      if (x + tip.offsetWidth > container.clientWidth - 6) {
        x = Math.max(6, pos.x - tip.offsetWidth - 14)
      }
      if (y + tip.offsetHeight > container.clientHeight - 6) {
        y = Math.max(6, pos.y - tip.offsetHeight - 16)
      }
      tip.style.left = `${x}px`
      tip.style.top = `${y}px`
    }
    instance.on('mouseover', 'node', (evt) => {
      const tip = tooltipRef.current
      if (!tip || !tipTitleRef.current || !tipSubRef.current) return
      const data = evt.target.data() as {
        name: string
        handle: string | null
        count: number
      }
      const proposals = `${data.count} proposal${data.count === 1 ? '' : 's'}`
      tipTitleRef.current.textContent = data.name
      tipSubRef.current.textContent = data.handle ? `@${data.handle} · ${proposals}` : proposals
      tip.style.display = 'block'
      moveTip(evt)
    })
    instance.on('mousemove', 'node', moveTip)
    instance.on('mouseout', 'node', hideTip)
    instance.on('pan zoom layoutstart', hideTip)

    const observer = new ResizeObserver(() => instance.resize())
    observer.observe(container)

    renderedKeyRef.current = ''
    renderedRefsRef.current = null
    setCy(instance)

    return () => {
      observer.disconnect()
      if (layoutTimerRef.current !== null) {
        window.clearTimeout(layoutTimerRef.current)
        layoutTimerRef.current = null
      }
      instance.destroy()
      setCy(null)
    }
  }, [])

  // Rebuild elements and re-run layout only when the author set truly changes.
  // Persisting nodes keep their positions and the incremental (non-randomized)
  // layout refines from there, so tightening the minimum-contributions filter
  // does not reshuffle the whole graph.
  useEffect(() => {
    if (!cy || cy.destroyed()) return
    const key = authors
      .map((a) => a.key)
      .sort()
      .join('\n')
    if (key === renderedKeyRef.current && refsByEip === renderedRefsRef.current) return
    const fresh = renderedKeyRef.current === '' || refsByEip !== renderedRefsRef.current
    renderedKeyRef.current = key
    renderedRefsRef.current = refsByEip
    hideTipRef.current()
    const elements = buildElements(authors, refsByEip)
    cy.batch(() => {
      const nextIds = new Set(elements.map((el) => String(el.data.id)))
      cy.elements().forEach((el) => {
        if (!nextIds.has(el.id())) el.remove()
      })
      const present = new Set(cy.elements().map((el) => el.id()))
      cy.add(elements.filter((el) => !present.has(String(el.data.id))))
    })
    applySelection(cy, selectedKeyRef.current)
    applyHighlight(cy, highlightKeysRef.current)
    if (authors.length > 0) {
      scheduleLayout(cy, {
        ...LAYOUT_OPTIONS,
        randomize: fresh,
        numIter: fresh ? freshIterations(authors.length) : INCREMENTAL_ITERATIONS,
      } as cytoscape.LayoutOptions)
    }
  }, [cy, authors, refsByEip])

  useEffect(() => {
    if (!cy || cy.destroyed()) return
    applySelection(cy, selectedKey)
    const fromTap = tapSelectRef.current === selectedKey
    tapSelectRef.current = null
    if (selectedKey === null || fromTap) return
    const node = cy.getElementById(selectedKey)
    if (node.empty()) return
    cy.stop()
    cy.animate({
      center: { eles: node },
      zoom: cy.zoom() < 0.75 ? 1.1 : cy.zoom(),
      duration: 350,
      easing: 'ease-in-out',
    })
  }, [cy, selectedKey, selectionNonce])

  useEffect(() => {
    if (!cy || cy.destroyed()) return
    applyHighlight(cy, highlightKeys)
  }, [cy, highlightKeys])

  const handleFit = () => {
    if (cy && !cy.destroyed() && cy.elements().nonempty()) cy.fit(cy.elements(), 30)
  }
  const handleLayout = () => {
    if (cy && !cy.destroyed() && authors.length > 0) {
      scheduleLayout(cy, {
        ...LAYOUT_OPTIONS,
        numIter: freshIterations(authors.length),
      } as cytoscape.LayoutOptions)
    }
  }

  return (
    <div className="agv-root">
      <div className="agv-canvas" ref={containerRef} />
      {layoutBusy && <div className="agv-busy">Computing layout...</div>}
      <div className="agv-tooltip" ref={tooltipRef}>
        <div className="agv-tooltip-title" ref={tipTitleRef} />
        <div className="agv-tooltip-sub" ref={tipSubRef} />
      </div>
      {selectedKey !== null && authors.length > 0 && !renderedKeys.has(selectedKey) && (
        <div className="agv-note">
          The selected author is hidden by the minimum-proposals filter.
        </div>
      )}
      {authors.length === 0 ? (
        <div className="agv-empty">No contributors match the current minimum.</div>
      ) : (
        <>
          <div className="agv-controls">
            <button type="button" className="btn-ghost agv-btn" onClick={handleFit}>
              Fit
            </button>
            <button type="button" className="btn-ghost agv-btn" onClick={handleLayout}>
              Layout
            </button>
          </div>
          <div className="agv-hint">scroll to zoom, drag to pan</div>
        </>
      )}
    </div>
  )
}
