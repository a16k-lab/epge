import { useEffect, useRef, useState } from 'react'
import cytoscape from 'cytoscape'
import fcose from 'cytoscape-fcose'
import type { Eip } from '../types'
import { CATEGORY_SHAPES, STATUS_COLORS } from '../lib/graphStyle'
import './GraphView.css'

cytoscape.use(fcose)

export interface GraphViewProps {
  eips: Eip[]
  visibleIds: Set<number>
  /**
   * True only while Proposals is the visible mode. The instance stays mounted
   * (display:none) across mode switches to preserve its pan/zoom, so re-center
   * animations are gated on this to avoid panning a zero-size hidden viewport
   * on selections made in other modes.
   */
  active: boolean
  selectedId: number | null
  /** Bumped on every selection so re-selecting the same id still re-centers. */
  selectionNonce: number
  highlightIds: Set<number>
  /** Proposals the user has marked as read; drawn with a check badge. */
  readIds: Set<number>
  onSelect: (id: number | null, origin?: 'tap') => void
}

// A small teal "read" check badge, drawn in the node's top-right corner.
const READ_BADGE =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20">' +
      '<circle cx="10" cy="10" r="9" fill="#2dd4bf" stroke="#0b0e14" stroke-width="1.6"/>' +
      '<path d="M5.5 10.5l3 3 6-6.5" fill="none" stroke="#0b0e14" stroke-width="2.4" ' +
      'stroke-linecap="round" stroke-linejoin="round"/></svg>',
  )

// Tuned to spread the ~868-node graph wide: strong repulsion and long ideal
// edges push clusters apart, near-zero gravity lets them occupy the canvas,
// and nodeSeparation keeps individual nodes from sitting inside each other.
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

function accentColor(): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()
  return value || '#627eea'
}

function buildStylesheet(accent: string): cytoscape.StylesheetJson {
  return [
    {
      selector: 'node',
      style: {
        shape: 'data(shape)',
        'background-color': 'data(color)',
        width: 'data(size)',
        height: 'data(size)',
        label: 'data(label)',
        'font-size': 9,
        color: '#dfe4ee',
        'text-outline-color': '#0b0e14',
        'text-outline-width': 2,
        'text-valign': 'center',
        'text-halign': 'center',
        'min-zoomed-font-size': 5,
        'border-width': 0,
      },
    },
    {
      selector: 'edge',
      style: {
        width: 1,
        'curve-style': 'bezier',
        'control-point-step-size': 24,
        'line-color': '#3a4358',
        'target-arrow-shape': 'triangle',
        'target-arrow-color': '#3a4358',
        'arrow-scale': 0.7,
        opacity: 0.85,
      },
    },
    {
      selector: 'node.gv-hl',
      style: {
        'overlay-color': accent,
        'overlay-opacity': 0.35,
        'overlay-padding': 5,
      },
    },
    {
      selector: 'node.gv-neighbor',
      style: {
        'border-width': 2,
        'border-color': '#93a6cf',
      },
    },
    {
      selector: 'node.gv-selected',
      style: {
        'border-width': 3.5,
        'border-color': accent,
      },
    },
    {
      selector: 'edge.gv-active',
      style: {
        width: 1.6,
        'line-color': '#5d6f9c',
        'target-arrow-color': '#5d6f9c',
        opacity: 1,
      },
    },
    {
      selector: '.gv-faded',
      style: {
        opacity: 0.15,
      },
    },
    {
      selector: 'node.gv-read',
      style: {
        'background-image': READ_BADGE,
        'background-image-containment': 'over',
        'background-clip': 'none',
        'background-width': '14px',
        'background-height': '14px',
        'background-position-x': '100%',
        'background-position-y': '0%',
        'background-repeat': 'no-repeat',
      },
    },
  ] as unknown as cytoscape.StylesheetJson
}

function nodeSize(degree: number): number {
  return Math.round(Math.min(44, 18 + Math.sqrt(degree) * 6.5))
}

function buildElements(eips: Eip[], visibleIds: Set<number>): cytoscape.ElementDefinition[] {
  const degrees = new Map<number, number>()
  const edges: cytoscape.ElementDefinition[] = []
  const seen = new Set<string>()
  for (const eip of eips) {
    if (!visibleIds.has(eip.id)) continue
    for (const req of eip.requires) {
      if (req === eip.id || !visibleIds.has(req)) continue
      const key = `${eip.id}-${req}`
      if (seen.has(key)) continue
      seen.add(key)
      edges.push({
        group: 'edges',
        data: { id: `e${key}`, source: String(eip.id), target: String(req) },
      })
      degrees.set(eip.id, (degrees.get(eip.id) ?? 0) + 1)
      degrees.set(req, (degrees.get(req) ?? 0) + 1)
    }
  }
  const nodes: cytoscape.ElementDefinition[] = []
  for (const eip of eips) {
    if (!visibleIds.has(eip.id)) continue
    nodes.push({
      group: 'nodes',
      data: {
        id: String(eip.id),
        label: String(eip.id),
        title: eip.title,
        status: eip.status,
        category: eip.category,
        source: eip.source,
        shape: CATEGORY_SHAPES[eip.category],
        color: STATUS_COLORS[eip.status],
        size: nodeSize(degrees.get(eip.id) ?? 0),
      },
    })
  }
  return nodes.concat(edges)
}

function applySelection(cy: cytoscape.Core, selectedId: number | null) {
  cy.batch(() => {
    cy.elements().removeClass('gv-selected gv-neighbor gv-faded gv-active')
    if (selectedId === null) return
    const node = cy.getElementById(String(selectedId))
    if (node.empty()) return
    const hood = node.closedNeighborhood()
    cy.elements().not(hood).addClass('gv-faded')
    node.addClass('gv-selected')
    hood.nodes().not(node).addClass('gv-neighbor')
    node.connectedEdges().addClass('gv-active')
  })
}

function applyHighlight(cy: cytoscape.Core, ids: Set<number>) {
  cy.batch(() => {
    cy.nodes('.gv-hl').removeClass('gv-hl')
    for (const id of ids) {
      const node = cy.getElementById(String(id))
      if (node.nonempty()) node.addClass('gv-hl')
    }
  })
}

function applyRead(cy: cytoscape.Core, ids: Set<number>) {
  cy.batch(() => {
    cy.nodes('.gv-read').removeClass('gv-read')
    for (const id of ids) {
      const node = cy.getElementById(String(id))
      if (node.nonempty()) node.addClass('gv-read')
    }
  })
}

export default function GraphView({
  eips,
  visibleIds,
  active,
  selectedId,
  selectionNonce,
  highlightIds,
  readIds,
  onSelect,
}: GraphViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const tooltipRef = useRef<HTMLDivElement | null>(null)
  const tipTitleRef = useRef<HTMLDivElement | null>(null)
  const tipStatusRef = useRef<HTMLDivElement | null>(null)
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
  const renderedEipsRef = useRef<Eip[] | null>(null)
  // Id of the last selection made by tapping a node, so external selections
  // (e.g. from search) can be told apart and centered on.
  const tapSelectRef = useRef<number | null>(null)

  const onSelectRef = useRef(onSelect)
  const selectedIdRef = useRef(selectedId)
  const highlightIdsRef = useRef(highlightIds)
  const readIdsRef = useRef(readIds)
  useEffect(() => {
    onSelectRef.current = onSelect
    selectedIdRef.current = selectedId
    highlightIdsRef.current = highlightIds
    readIdsRef.current = readIds
  })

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
      const id = Number(evt.target.id())
      tapSelectRef.current = id
      onSelectRef.current(id, 'tap')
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
      if (!tip || !tipTitleRef.current || !tipStatusRef.current) return
      const data = evt.target.data() as {
        id: string
        title: string
        status: string
        source: string
      }
      const prefix = data.source === 'erc' ? 'ERC' : 'EIP'
      tipTitleRef.current.textContent = `${prefix}-${data.id} ${data.title}`
      tipStatusRef.current.textContent = data.status
      tip.style.display = 'block'
      moveTip(evt)
    })
    instance.on('mousemove', 'node', moveTip)
    instance.on('mouseout', 'node', hideTip)
    instance.on('pan zoom layoutstart', hideTip)

    const observer = new ResizeObserver(() => instance.resize())
    observer.observe(container)

    renderedKeyRef.current = ''
    renderedEipsRef.current = null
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

  // Rebuild elements and re-run layout only when the visible set truly changes.
  // Persisting nodes keep their positions and the incremental (non-randomized)
  // layout refines from there, so filter toggles do not reshuffle the graph.
  useEffect(() => {
    if (!cy || cy.destroyed()) return
    const key = Array.from(visibleIds)
      .sort((a, b) => a - b)
      .join(',')
    if (key === renderedKeyRef.current && eips === renderedEipsRef.current) return
    const fresh = renderedKeyRef.current === '' || eips !== renderedEipsRef.current
    renderedKeyRef.current = key
    renderedEipsRef.current = eips
    hideTipRef.current()
    const elements = buildElements(eips, visibleIds)
    cy.batch(() => {
      const nextIds = new Set(elements.map((el) => String(el.data.id)))
      cy.elements().forEach((el) => {
        if (!nextIds.has(el.id())) el.remove()
      })
      const present = new Set(cy.elements().map((el) => el.id()))
      cy.add(elements.filter((el) => !present.has(String(el.data.id))))
      for (const el of elements) {
        if (el.group !== 'nodes') continue
        const node = cy.getElementById(String(el.data.id))
        if (node.nonempty()) node.data('size', el.data.size)
      }
    })
    applySelection(cy, selectedIdRef.current)
    applyHighlight(cy, highlightIdsRef.current)
    applyRead(cy, readIdsRef.current)
    if (visibleIds.size > 0) {
      scheduleLayout(cy, {
        ...LAYOUT_OPTIONS,
        randomize: fresh,
        numIter: fresh ? freshIterations(visibleIds.size) : INCREMENTAL_ITERATIONS,
      } as cytoscape.LayoutOptions)
    }
  }, [cy, eips, visibleIds])

  useEffect(() => {
    if (!cy || cy.destroyed()) return
    // Keep the selection classes in sync even while hidden so the graph looks
    // right on re-show, but never pan/zoom unless Proposals is the visible
    // mode: this instance shares selectedId/selectionNonce with the learning
    // graph, and centering against a display:none (zero-size) viewport would
    // leave it mis-panned and defeat the preserved-pan design.
    applySelection(cy, selectedId)
    const fromTap = tapSelectRef.current === selectedId
    tapSelectRef.current = null
    if (!active) return
    if (selectedId === null || fromTap) return
    const node = cy.getElementById(String(selectedId))
    if (node.empty()) return
    cy.stop()
    cy.animate({
      center: { eles: node },
      zoom: cy.zoom() < 0.75 ? 1.1 : cy.zoom(),
      duration: 350,
      easing: 'ease-in-out',
    })
  }, [cy, active, selectedId, selectionNonce])

  useEffect(() => {
    if (!cy || cy.destroyed()) return
    applyHighlight(cy, highlightIds)
  }, [cy, highlightIds])

  useEffect(() => {
    if (!cy || cy.destroyed()) return
    applyRead(cy, readIds)
  }, [cy, readIds])

  const handleFit = () => {
    if (cy && !cy.destroyed() && cy.elements().nonempty()) cy.fit(cy.elements(), 40)
  }
  const handleLayout = () => {
    if (cy && !cy.destroyed() && visibleIds.size > 0) {
      scheduleLayout(cy, {
        ...LAYOUT_OPTIONS,
        numIter: freshIterations(visibleIds.size),
      } as cytoscape.LayoutOptions)
    }
  }

  return (
    <div className="gv-root">
      <div className="gv-canvas" ref={containerRef} />
      {layoutBusy && <div className="gv-busy">Computing layout...</div>}
      <div className="gv-tooltip" ref={tooltipRef}>
        <div className="gv-tooltip-title" ref={tipTitleRef} />
        <div className="gv-tooltip-status" ref={tipStatusRef} />
      </div>
      {selectedId !== null && visibleIds.size > 0 && !visibleIds.has(selectedId) && (
        <div className="gv-note">The selected proposal is hidden by the current filters.</div>
      )}
      {visibleIds.size === 0 ? (
        <div className="gv-empty">No proposals match the current filters.</div>
      ) : (
        <>
          <div className="gv-controls">
            <button type="button" className="btn-ghost gv-btn" onClick={handleFit}>
              Fit
            </button>
            <button type="button" className="btn-ghost gv-btn" onClick={handleLayout}>
              Layout
            </button>
          </div>
          <div className="gv-hint">scroll to zoom, drag to pan</div>
        </>
      )}
    </div>
  )
}
