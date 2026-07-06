import { useEffect, useMemo, useRef, useState } from 'react'
import cytoscape from 'cytoscape'
import type { Eip } from '../types'
import {
  ALL_DIFFICULTY_LEVELS,
  DIFFICULTY_COLORS,
  DIFFICULTY_LABELS,
  type DifficultyLevel,
  type LearningIndex,
} from '../lib/learning'
import './LearnGraphView.css'

export interface LearnGraphViewProps {
  eips: Eip[]
  learningIndex: LearningIndex
  /** Candidate nodes: proposals that participate in the requires graph. */
  connectedIds: Set<number>
  activeLevels: Set<DifficultyLevel>
  /** Within-layer ordering axis. */
  layout: 'difficulty' | 'timeline'
  /**
   * True only while Learn is the visible mode. The instance stays mounted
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
  /** Reading path to emphasize as a route through the tree. */
  pathIds: number[]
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

// Deterministic layered spacing: one column per horizontal slot, one row per
// prerequisite depth. Computed positions make this instant for ~800 nodes,
// so a force layout (fcose) is deliberately never used here.
const COLUMN_SPACING = 70
const ROW_SPACING = 110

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
        'background-color': 'data(color)',
        width: 'data(size)',
        height: 'data(size)',
        label: 'data(label)',
        'font-size': 9,
        color: '#0b0e14',
        'text-outline-color': '#e6e9f0',
        'text-outline-width': 1.4,
        'text-valign': 'center',
        'text-halign': 'center',
        'min-zoomed-font-size': 6,
        'border-width': 0,
      },
    },
    {
      selector: 'edge',
      style: {
        width: 1,
        'curve-style': 'bezier',
        'control-point-step-size': 20,
        'line-color': '#3a4358',
        // Edges are added source = prerequisite (higher), target = dependent
        // (lower), so the arrow at the target points downward: "after A, B".
        // Rows come from a longest-path pass over the rendered edges, so every
        // edge points downward except the one back-edge each genuine
        // requires-cycle unavoidably needs.
        'target-arrow-shape': 'triangle',
        'target-arrow-color': '#3a4358',
        'arrow-scale': 0.7,
        opacity: 0.75,
      },
    },
    {
      selector: 'node.lgv-hl',
      style: {
        'overlay-color': accent,
        'overlay-opacity': 0.35,
        'overlay-padding': 5,
      },
    },
    {
      selector: 'node.lgv-neighbor',
      style: {
        'border-width': 2,
        'border-color': '#c7d2ea',
      },
    },
    {
      selector: 'node.lgv-selected',
      style: {
        'border-width': 3.5,
        'border-color': accent,
      },
    },
    {
      selector: 'edge.lgv-active',
      style: {
        width: 1.6,
        'line-color': '#5d6f9c',
        'target-arrow-color': '#5d6f9c',
        opacity: 1,
      },
    },
    {
      selector: 'node.lgv-path',
      style: {
        'border-width': 3,
        'border-color': '#facc15',
        'overlay-color': '#facc15',
        'overlay-opacity': 0.2,
        'overlay-padding': 4,
      },
    },
    {
      selector: 'edge.lgv-path',
      style: {
        width: 3,
        'line-color': '#facc15',
        'target-arrow-color': '#facc15',
        opacity: 1,
      },
    },
    {
      selector: '.lgv-faded',
      style: {
        opacity: 0.15,
      },
    },
    {
      selector: 'node.lgv-read',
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

/** Node diameter grows with how many rendered proposals build on it. */
function nodeSize(downstream: number): number {
  return Math.round(Math.min(42, 16 + Math.sqrt(downstream) * 6))
}

interface LayoutResult {
  elements: cytoscape.ElementDefinition[]
  positions: Map<string, { x: number; y: number }>
}

// Builds nodes and edges for the rendered set and assigns each node an explicit
// (x, y): y from prerequisite depth (shallow at top), x from the within-layer
// order along the chosen axis, with every layer centered horizontally.
function buildLayout(
  eips: Eip[],
  learningIndex: LearningIndex,
  connectedIds: Set<number>,
  activeLevels: Set<DifficultyLevel>,
  layout: 'difficulty' | 'timeline',
): LayoutResult {
  const eipById = new Map(eips.map((e) => [e.id, e]))
  const rendered = new Set<number>()
  for (const id of connectedIds) {
    const info = learningIndex.byId.get(id)
    if (info && activeLevels.has(info.level) && eipById.has(id)) rendered.add(id)
  }

  // Downward out-degree here: how many rendered proposals directly build on
  // each node, which drives node size.
  const downstream = new Map<number, number>()
  const edges: cytoscape.ElementDefinition[] = []
  const seen = new Set<string>()
  for (const id of rendered) {
    const eip = eipById.get(id)
    if (!eip) continue
    for (const req of eip.requires) {
      if (req === id || !rendered.has(req)) continue
      const key = `${req}-${id}`
      if (seen.has(key)) continue
      seen.add(key)
      edges.push({
        group: 'edges',
        // source = prerequisite (higher), target = dependent (lower).
        data: { id: `e${key}`, source: String(req), target: String(id) },
      })
      downstream.set(req, (downstream.get(req) ?? 0) + 1)
    }
  }

  // Row per node = the longest prerequisite chain within the rendered set,
  // computed over the rendered requires-edges (not the global learning depth).
  // The global depth cuts cycles by treating in-progress nodes as depth 0,
  // which is not monotonic along edges and made some edges point upward; this
  // local longest-path pass keeps every acyclic edge pointing downward
  // (target strictly below source). Genuine requires-cycles (rare, author
  // written) still force one edge per cycle to point back up, which is
  // unavoidable in any layered layout.
  const prereqsOf = new Map<number, number[]>()
  for (const id of rendered) prereqsOf.set(id, [])
  for (const id of rendered) {
    const eip = eipById.get(id)
    if (!eip) continue
    for (const req of eip.requires) {
      if (req === id || !rendered.has(req)) continue
      prereqsOf.get(id)!.push(req)
    }
  }
  const rowOf = new Map<number, number>()
  const inProgress = new Set<number>()
  const computeRow = (id: number): number => {
    const cached = rowOf.get(id)
    if (cached !== undefined) return cached
    if (inProgress.has(id)) return 0 // cycle back-edge: break without recursing
    inProgress.add(id)
    let row = 0
    for (const req of prereqsOf.get(id) ?? []) {
      row = Math.max(row, computeRow(req) + 1)
    }
    inProgress.delete(id)
    rowOf.set(id, row)
    return row
  }
  for (const id of rendered) computeRow(id)

  // Group rendered ids by row, then order each layer along the chosen axis.
  const layers = new Map<number, number[]>()
  for (const id of rendered) {
    const depth = rowOf.get(id) ?? 0
    const list = layers.get(depth)
    if (list) list.push(id)
    else layers.set(depth, [id])
  }

  const compare = (a: number, b: number): number => {
    if (layout === 'timeline') {
      const createdA = eipById.get(a)?.created ?? ''
      const createdB = eipById.get(b)?.created ?? ''
      if (createdA !== createdB) return createdA < createdB ? -1 : 1
      return a - b
    }
    const scoreA = learningIndex.byId.get(a)?.score ?? 0
    const scoreB = learningIndex.byId.get(b)?.score ?? 0
    if (scoreA !== scoreB) return scoreA - scoreB
    return a - b
  }

  const positions = new Map<string, { x: number; y: number }>()
  const nodes: cytoscape.ElementDefinition[] = []
  for (const [depth, ids] of layers) {
    ids.sort(compare)
    const width = (ids.length - 1) * COLUMN_SPACING
    const startX = -width / 2
    const y = depth * ROW_SPACING
    ids.forEach((id, col) => {
      const eip = eipById.get(id)
      if (!eip) return
      const info = learningIndex.byId.get(id)
      const level = info?.level ?? 1
      const x = startX + col * COLUMN_SPACING
      positions.set(String(id), { x, y })
      nodes.push({
        group: 'nodes',
        data: {
          id: String(id),
          label: String(id),
          title: eip.title,
          source: eip.source,
          level,
          color: DIFFICULTY_COLORS[level],
          size: nodeSize(downstream.get(id) ?? 0),
        },
        position: { x, y },
      })
    })
  }

  return { elements: nodes.concat(edges), positions }
}

function applySelection(cy: cytoscape.Core, selectedId: number | null) {
  cy.batch(() => {
    cy.elements().removeClass('lgv-selected lgv-neighbor lgv-faded lgv-active')
    if (selectedId === null) return
    const node = cy.getElementById(String(selectedId))
    if (node.empty()) return
    // Emphasize the whole learning chain: prerequisite ancestors above and
    // dependents below, plus the edges connecting them to the selection.
    const ancestors = node.predecessors()
    const descendants = node.successors()
    const related = node.union(ancestors).union(descendants)
    cy.elements().not(related).addClass('lgv-faded')
    node.addClass('lgv-selected')
    related.nodes().not(node).addClass('lgv-neighbor')
    related.edges().addClass('lgv-active')
  })
}

function applyHighlight(cy: cytoscape.Core, ids: Set<number>) {
  cy.batch(() => {
    cy.nodes('.lgv-hl').removeClass('lgv-hl')
    for (const id of ids) {
      const node = cy.getElementById(String(id))
      if (node.nonempty()) node.addClass('lgv-hl')
    }
  })
}

function applyRead(cy: cytoscape.Core, ids: Set<number>) {
  cy.batch(() => {
    cy.nodes('.lgv-read').removeClass('lgv-read')
    for (const id of ids) {
      const node = cy.getElementById(String(id))
      if (node.nonempty()) node.addClass('lgv-read')
    }
  })
}

// Bright route: mark path nodes, and thicken every rendered edge whose two
// endpoints are both on the path. The path is a topological reading order, not
// a single chain, so consecutive entries are often not directly linked;
// highlighting all in-path requires-edges keeps the route connected instead of
// leaving gaps wherever adjacent steps lack a direct edge.
function applyPath(cy: cytoscape.Core, pathIds: number[]) {
  cy.batch(() => {
    cy.elements().removeClass('lgv-path')
    if (pathIds.length === 0) return
    const inPath = new Set(pathIds.map(String))
    for (const id of inPath) {
      const node = cy.getElementById(id)
      if (node.nonempty()) node.addClass('lgv-path')
    }
    cy.edges().forEach((edge) => {
      if (inPath.has(edge.source().id()) && inPath.has(edge.target().id())) {
        edge.addClass('lgv-path')
      }
    })
  })
}

export default function LearnGraphView({
  eips,
  learningIndex,
  connectedIds,
  activeLevels,
  layout,
  active,
  selectedId,
  selectionNonce,
  highlightIds,
  readIds,
  pathIds,
  onSelect,
}: LearnGraphViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const tooltipRef = useRef<HTMLDivElement | null>(null)
  const tipTitleRef = useRef<HTMLDivElement | null>(null)
  const tipMetaRef = useRef<HTMLDivElement | null>(null)
  const tipDotRef = useRef<HTMLSpanElement | null>(null)
  const tipLevelRef = useRef<HTMLSpanElement | null>(null)
  const hideTipRef = useRef<() => void>(() => {})
  const [cy, setCy] = useState<cytoscape.Core | null>(null)

  const positionsRef = useRef<Map<string, { x: number; y: number }>>(new Map())
  const renderedKeyRef = useRef('')
  // Id of the last selection made by tapping a node, so external selections
  // (e.g. from search or the sidebar) can be told apart and centered on.
  const tapSelectRef = useRef<number | null>(null)

  const onSelectRef = useRef(onSelect)
  const selectedIdRef = useRef(selectedId)
  const highlightIdsRef = useRef(highlightIds)
  const readIdsRef = useRef(readIds)
  const pathIdsRef = useRef(pathIds)
  useEffect(() => {
    onSelectRef.current = onSelect
    selectedIdRef.current = selectedId
    highlightIdsRef.current = highlightIds
    readIdsRef.current = readIds
    pathIdsRef.current = pathIds
  })

  // Rendered set as a stable key so element rebuilds happen only on real
  // changes to the visible ids, the ordering axis, or the dataset.
  const renderedIds = useMemo(() => {
    const ids: number[] = []
    for (const id of connectedIds) {
      const info = learningIndex.byId.get(id)
      if (info && activeLevels.has(info.level)) ids.push(id)
    }
    ids.sort((a, b) => a - b)
    return ids
  }, [connectedIds, activeLevels, learningIndex])

  const nodeCount = renderedIds.length

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const instance = cytoscape({
      container,
      elements: [],
      style: buildStylesheet(accentColor()),
      wheelSensitivity: 0.25,
      minZoom: 0.06,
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
      if (
        !tip ||
        !tipTitleRef.current ||
        !tipMetaRef.current ||
        !tipDotRef.current ||
        !tipLevelRef.current
      ) {
        return
      }
      const data = evt.target.data() as {
        id: string
        title: string
        source: string
        level: DifficultyLevel
      }
      const prefix = data.source === 'erc' ? 'ERC' : 'EIP'
      tipTitleRef.current.textContent = `${prefix}-${data.id} ${data.title}`
      tipDotRef.current.style.background = DIFFICULTY_COLORS[data.level]
      tipLevelRef.current.textContent = DIFFICULTY_LABELS[data.level]
      tip.style.display = 'block'
      moveTip(evt)
    })
    instance.on('mousemove', 'node', moveTip)
    instance.on('mouseout', 'node', hideTip)
    instance.on('pan zoom', hideTip)

    const observer = new ResizeObserver(() => instance.resize())
    observer.observe(container)

    renderedKeyRef.current = ''
    positionsRef.current = new Map()
    setCy(instance)

    return () => {
      observer.disconnect()
      instance.destroy()
      setCy(null)
    }
  }, [])

  // Rebuild elements and reassign preset positions whenever the rendered set or
  // the ordering axis changes. Positioning is deterministic and instant, so the
  // whole element set is replaced rather than diffed.
  useEffect(() => {
    if (!cy || cy.destroyed()) return
    const key = `${layout}|${renderedIds.join(',')}`
    if (key === renderedKeyRef.current) return
    renderedKeyRef.current = key
    hideTipRef.current()
    const { elements, positions } = buildLayout(
      eips,
      learningIndex,
      connectedIds,
      activeLevels,
      layout,
    )
    positionsRef.current = positions
    cy.batch(() => {
      cy.elements().remove()
      cy.add(elements)
    })
    cy.layout({ name: 'preset', fit: false }).run()
    applySelection(cy, selectedIdRef.current)
    applyHighlight(cy, highlightIdsRef.current)
    applyRead(cy, readIdsRef.current)
    applyPath(cy, pathIdsRef.current)
    if (cy.elements().nonempty()) cy.fit(cy.elements(), 40)
  }, [cy, eips, learningIndex, connectedIds, activeLevels, layout, renderedIds])

  useEffect(() => {
    if (!cy || cy.destroyed()) return
    // Keep the selection classes in sync even while hidden so the graph looks
    // right on re-show, but never pan/zoom unless Learn is the visible mode:
    // this instance shares selectedId/selectionNonce with the proposals graph,
    // and centering against a display:none (zero-size) viewport would leave it
    // mis-panned and defeat the preserved-pan design.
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

  useEffect(() => {
    if (!cy || cy.destroyed()) return
    applyPath(cy, pathIds)
  }, [cy, pathIds])

  const handleFit = () => {
    if (cy && !cy.destroyed() && cy.elements().nonempty()) cy.fit(cy.elements(), 40)
  }
  const handleRecenter = () => {
    if (!cy || cy.destroyed() || cy.elements().empty()) return
    const positions = positionsRef.current
    cy.batch(() => {
      cy.nodes().forEach((node) => {
        const pos = positions.get(node.id())
        if (pos) node.position(pos)
      })
    })
    cy.fit(cy.elements(), 40)
  }

  return (
    <div className="lgv-root">
      <div className="lgv-canvas" ref={containerRef} />
      <div className="lgv-tooltip" ref={tooltipRef}>
        <div className="lgv-tooltip-title" ref={tipTitleRef} />
        <div className="lgv-tooltip-meta" ref={tipMetaRef}>
          <span className="lgv-tooltip-dot" ref={tipDotRef} />
          <span ref={tipLevelRef} />
        </div>
      </div>
      {selectedId !== null && nodeCount > 0 && !renderedIds.includes(selectedId) && (
        <div className="lgv-note">The selected proposal is hidden by the difficulty filter.</div>
      )}
      {nodeCount === 0 ? (
        <div className="lgv-empty">No proposals match the current difficulty filter.</div>
      ) : (
        <>
          <div className="lgv-controls">
            <button type="button" className="btn-ghost lgv-btn" onClick={handleFit}>
              Fit
            </button>
            <button type="button" className="btn-ghost lgv-btn" onClick={handleRecenter}>
              Re-center
            </button>
          </div>
          <div className="lgv-legend">
            {ALL_DIFFICULTY_LEVELS.map((level) => (
              <span key={level} className="lgv-legend-item">
                <span
                  className="lgv-legend-dot"
                  style={{ background: DIFFICULTY_COLORS[level] }}
                />
                {DIFFICULTY_LABELS[level]}
              </span>
            ))}
          </div>
          <div className="lgv-hint">top = start here, down = builds on it</div>
        </>
      )}
    </div>
  )
}
