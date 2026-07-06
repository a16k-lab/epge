import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import type { MouseEvent } from 'react'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import type { Eip } from '../types'
import { parseAuthorRefs } from '../lib/authors'
import { CATEGORY_GLYPHS, STATUS_COLORS } from '../lib/graphStyle'
import { loadSpec } from '../lib/data'
import { toggleRead, useReadIds } from '../lib/progress'
import './DetailPanel.css'

export interface DetailPanelProps {
  eip: Eip | null
  eips: Eip[]
  /** Ids of proposals that require the selected proposal. */
  requiredBy: number[]
  onSelect: (id: number) => void
  /** Called with an author key when an author name is clicked. */
  onSelectAuthor: (key: string) => void
}

type SpecState =
  | { phase: 'idle' }
  | { phase: 'loading' }
  | { phase: 'ready'; html: string }
  | { phase: 'error'; message: string }

const PROPOSAL_REF_PATTERNS = [
  /^(?:\.\/)?(?:eip|erc)-(\d+)(?:\.md)?(?:#.*)?$/i,
  /^https?:\/\/eips\.ethereum\.org\/EIPS\/eip-(\d+)\/?(?:#.*)?$/i,
  /^https?:\/\/ercs\.ethereum\.org\/ERCS\/erc-(\d+)\/?(?:#.*)?$/i,
]

function parseProposalRef(href: string): number | null {
  for (const pattern of PROPOSAL_REF_PATTERNS) {
    const match = pattern.exec(href)
    if (match) return Number(match[1])
  }
  return null
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}

/** Markdown -> sanitized HTML, with asset URLs made absolute and external links hardened. */
function renderSpec(markdown: string, source: Eip['source']): string {
  const assetHost = source === 'erc' ? 'https://ercs.ethereum.org' : 'https://eips.ethereum.org'
  const html = marked.parse(markdown, { gfm: true, async: false })
  const hook = (node: Element) => {
    for (const attr of ['href', 'src']) {
      const value = node.getAttribute(attr)
      if (!value) continue
      // Proposal cross-references become canonical absolute URLs: known ids are
      // intercepted on click, unknown ones open the real site in a new tab.
      const proposal = /^(?:\.\/)?(eip|erc)-(\d+)(?:\.md)?((?:#.*)?)$/i.exec(value)
      if (attr === 'href' && proposal) {
        const canonical =
          proposal[1].toLowerCase() === 'erc'
            ? `https://ercs.ethereum.org/ERCS/erc-${proposal[2]}${proposal[3]}`
            : `https://eips.ethereum.org/EIPS/eip-${proposal[2]}${proposal[3]}`
        node.setAttribute(attr, canonical)
        continue
      }
      // Any other relative reference (assets, adjacent files) resolves against
      // the source repo's site instead of 404ing inside the SPA.
      const relative = /^\.{1,2}\/(.+)$/.exec(value)
      if (relative) node.setAttribute(attr, `${assetHost}/${relative[1]}`)
    }
    if (node.tagName === 'A') {
      const href = node.getAttribute('href')
      if (href && /^https?:\/\//i.test(href)) {
        node.setAttribute('target', '_blank')
        node.setAttribute('rel', 'noopener noreferrer')
      }
    }
  }
  DOMPurify.addHook('afterSanitizeAttributes', hook)
  try {
    return DOMPurify.sanitize(html)
  } finally {
    DOMPurify.removeHook('afterSanitizeAttributes', hook)
  }
}

export default function DetailPanel({
  eip,
  eips,
  requiredBy,
  onSelect,
  onSelectAuthor,
}: DetailPanelProps) {
  const [spec, setSpec] = useState<SpecState>({ phase: 'idle' })
  // Bumped by the Retry button so transient fetch failures are recoverable in place.
  const [retryNonce, setRetryNonce] = useState(0)
  const scrollRef = useRef<HTMLDivElement>(null)

  const byId = useMemo(() => new Map(eips.map((e) => [e.id, e])), [eips])

  const authorRefs = useMemo(() => (eip ? parseAuthorRefs(eip.authors) : []), [eip])

  const readIds = useReadIds()
  const isReadNow = eip ? readIds.has(eip.id) : false

  useEffect(() => {
    scrollRef.current?.scrollTo(0, 0)
    if (!eip) {
      setSpec({ phase: 'idle' })
      return
    }
    let cancelled = false
    setSpec({ phase: 'loading' })
    const { id, source } = eip
    loadSpec(id)
      .then((markdown) => renderSpec(markdown, source))
      .then((html) => {
        if (!cancelled) setSpec({ phase: 'ready', html })
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setSpec({ phase: 'error', message: err instanceof Error ? err.message : String(err) })
        }
      })
    return () => {
      cancelled = true
    }
  }, [eip, retryNonce])

  const handleSpecClick = (event: MouseEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    const anchor = (event.target as HTMLElement).closest('a')
    if (!anchor) return
    const href = anchor.getAttribute('href')
    if (!href) return
    const id = parseProposalRef(href)
    if (id !== null && byId.has(id)) {
      event.preventDefault()
      onSelect(id)
    }
    // Unknown ids fall through to the link's canonical URL in a new tab.
  }

  if (!eip) {
    return (
      <div className="dp dp-empty">
        <span className="dp-empty-glyph" aria-hidden="true">
          ◇
        </span>
        <h2>No proposal selected</h2>
        <p>Click a node in the graph, or search for a proposal above, to read its spec here.</p>
      </div>
    )
  }

  const designation = `${eip.source === 'erc' ? 'ERC' : 'EIP'}-${eip.id}`
  const statusColor = STATUS_COLORS[eip.status]

  const relationRow = (label: string, ids: number[]) => {
    if (ids.length === 0) return null
    return (
      <div className="dp-relation-row">
        <span className="dp-relation-label">{label}</span>
        <span className="dp-relation-chips">
          {ids.map((id) => {
            const target = byId.get(id)
            return target ? (
              <button
                key={id}
                type="button"
                className="chip clickable dp-relchip"
                title={target.title}
                onClick={() => onSelect(id)}
              >
                {id}
              </button>
            ) : (
              <span key={id} className="chip dp-relchip dp-relchip-unknown">
                {id}
              </span>
            )
          })}
        </span>
      </div>
    )
  }

  return (
    <div className="dp">
      <div className="dp-scroll" ref={scrollRef}>
        <header className="dp-head">
          <div className="dp-chips">
            <span className="dp-designation">{designation}</span>
            <span
              className="dp-chip"
              style={{
                color: statusColor,
                background: `${statusColor}1f`,
                borderColor: `${statusColor}59`,
              }}
            >
              {eip.status}
            </span>
            <span className="dp-chip dp-chip-category">
              <span className="dp-glyph" aria-hidden="true">
                {CATEGORY_GLYPHS[eip.category]}
              </span>
              {eip.category}
              {eip.type !== eip.category && <span className="dp-chip-sub">{eip.type}</span>}
            </span>
          </div>
          <h2 className="dp-title">{eip.title}</h2>
          <div className="dp-meta">Created {eip.created}</div>
          <div className="dp-authors">
            {authorRefs.length > 0
              ? authorRefs.map((ref, i) => (
                  <Fragment key={ref.key}>
                    {i > 0 && ', '}
                    <button
                      type="button"
                      className="dp-author-btn"
                      title="View contributions"
                      onClick={() => onSelectAuthor(ref.key)}
                    >
                      {ref.name}
                    </button>
                  </Fragment>
                ))
              : eip.authors}
          </div>
          {eip.description && <p className="dp-description">{eip.description}</p>}
          <div className="dp-actions">
            <button
              type="button"
              className={isReadNow ? 'dp-read-btn is-read' : 'dp-read-btn'}
              onClick={() => toggleRead(eip.id)}
              aria-pressed={isReadNow}
            >
              {isReadNow ? '✓ Read' : 'Mark as read'}
            </button>
            <a className="dp-external" href={eip.url} target="_blank" rel="noopener noreferrer">
              View on {hostnameOf(eip.url)} ↗
            </a>
          </div>
        </header>

        {(eip.requires.length > 0 || requiredBy.length > 0) && (
          <section className="dp-relations">
            {relationRow('Requires', eip.requires)}
            {relationRow('Required by', requiredBy)}
          </section>
        )}

        <section className="dp-spec">
          {spec.phase === 'loading' && <div className="dp-spec-note">Loading spec...</div>}
          {spec.phase === 'error' && (
            <div className="dp-spec-note dp-spec-error">
              <p>{spec.message}</p>
              <p>
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => setRetryNonce((n) => n + 1)}
                >
                  Retry
                </button>
              </p>
              <p>
                Or read it directly on{' '}
                <a href={eip.url} target="_blank" rel="noopener noreferrer">
                  {hostnameOf(eip.url)}
                </a>
                .
              </p>
            </div>
          )}
          {spec.phase === 'ready' && (
            <div
              className="dp-markdown"
              onClick={handleSpecClick}
              dangerouslySetInnerHTML={{ __html: spec.html }}
            />
          )}
        </section>
      </div>
    </div>
  )
}
