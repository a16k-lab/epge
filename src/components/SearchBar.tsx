import { useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import type { Eip } from '../types'
import type { Author } from '../lib/authors'
import { searchAuthors, searchEips } from '../lib/search'
import { STATUS_COLORS } from '../lib/graphStyle'
import './SearchBar.css'

export interface SearchBarProps {
  /** In 'proposals' mode search proposals; in 'authors' mode search contributors. */
  mode: 'proposals' | 'authors'
  eips: Eip[]
  authors: Author[]
  /** Fires with the full list of matching ids whenever the query changes ([] to clear). */
  onHighlight: (ids: number[]) => void
  onSelect: (id: number) => void
  onHighlightAuthors: (keys: string[]) => void
  onSelectAuthor: (key: string) => void
}

const DROPDOWN_SIZE = 12
const HIGHLIGHT_CAP = 200
const DEBOUNCE_MS = 150

export default function SearchBar({
  mode,
  eips,
  authors,
  onHighlight,
  onSelect,
  onHighlightAuthors,
  onSelectAuthor,
}: SearchBarProps) {
  const [query, setQuery] = useState('')
  const [hitIds, setHitIds] = useState<number[]>([])
  const [authorHits, setAuthorHits] = useState<Author[]>([])
  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(-1)

  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLUListElement>(null)

  // App recreates the highlight callbacks each render; refs keep the effects off those identities.
  const highlightRef = useRef(onHighlight)
  const highlightAuthorsRef = useRef(onHighlightAuthors)
  useEffect(() => {
    highlightRef.current = onHighlight
    highlightAuthorsRef.current = onHighlightAuthors
  })

  const byId = useMemo(() => {
    const map = new Map<number, Eip>()
    for (const eip of eips) map.set(eip.id, eip)
    return map
  }, [eips])

  // Switching mode resets the query, the dropdown, and both highlight channels.
  useEffect(() => {
    setQuery('')
    setHitIds([])
    setAuthorHits([])
    setOpen(false)
    setActiveIndex(-1)
    highlightRef.current([])
    highlightAuthorsRef.current([])
  }, [mode])

  useEffect(() => {
    if (!query.trim()) {
      setHitIds([])
      setAuthorHits([])
      setOpen(false)
      setActiveIndex(-1)
      highlightRef.current([])
      highlightAuthorsRef.current([])
      return
    }
    // The visible results are stale for the new query until the debounce
    // fires; dropping the arrow-key selection now keeps Enter from picking a
    // result that belongs to the previous query.
    setActiveIndex(-1)
    const timer = window.setTimeout(() => {
      if (mode === 'proposals') {
        const hits = searchEips(query, HIGHLIGHT_CAP)
        highlightRef.current(hits.map((hit) => hit.id))
        setHitIds(hits.slice(0, DROPDOWN_SIZE).map((hit) => hit.id))
        setAuthorHits([])
      } else {
        const hits = searchAuthors(authors, query, HIGHLIGHT_CAP)
        highlightAuthorsRef.current(hits.map((author) => author.key))
        setAuthorHits(hits.slice(0, DROPDOWN_SIZE))
        setHitIds([])
      }
      setActiveIndex(-1)
      setOpen(true)
    }, DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [query, mode, authors])

  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [])

  useEffect(() => {
    if (activeIndex < 0) return
    listRef.current?.children[activeIndex]?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex])

  const rowCount = mode === 'proposals' ? hitIds.length : authorHits.length

  const closeDropdown = () => {
    setOpen(false)
    setActiveIndex(-1)
  }

  const selectProposal = (id: number) => {
    onSelect(id)
    closeDropdown()
  }

  const selectAuthor = (key: string) => {
    onSelectAuthor(key)
    closeDropdown()
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      // preventDefault keeps Chromium's native search-input clear from wiping the query.
      event.preventDefault()
      closeDropdown()
      inputRef.current?.blur()
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      if (open && activeIndex >= 0) {
        if (mode === 'proposals' && hitIds[activeIndex] !== undefined) {
          selectProposal(hitIds[activeIndex])
          return
        }
        if (mode === 'authors' && authorHits[activeIndex] !== undefined) {
          selectAuthor(authorHits[activeIndex].key)
          return
        }
      }
      // Search fresh so Enter during the debounce window cannot pick a stale result.
      if (mode === 'proposals') {
        const fresh = searchEips(query, 1)
        if (fresh.length > 0) selectProposal(fresh[0].id)
      } else {
        const fresh = searchAuthors(authors, query, 1)
        if (fresh.length > 0) selectAuthor(fresh[0].key)
      }
      return
    }
    if (rowCount === 0) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setOpen(true)
      setActiveIndex((i) => Math.min(i + 1, rowCount - 1))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveIndex((i) => Math.max(i - 1, 0))
    }
  }

  const clear = () => {
    setQuery('')
    inputRef.current?.focus()
  }

  const placeholder = mode === 'proposals' ? 'Search EIPs and ERCs...' : 'Search contributors...'
  const ariaLabel = mode === 'proposals' ? 'Search EIPs and ERCs' : 'Search contributors'

  return (
    <div className="sb-root" ref={rootRef}>
      <input
        ref={inputRef}
        type="search"
        className="sb-input"
        placeholder={placeholder}
        aria-label={ariaLabel}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={onKeyDown}
        onFocus={() => {
          if (query.trim()) setOpen(true)
        }}
      />
      {query !== '' && (
        <button type="button" className="sb-clear" onClick={clear} aria-label="Clear search">
          ×
        </button>
      )}
      {open &&
        (rowCount > 0 ? (
          <ul
            className="sb-dropdown"
            role="listbox"
            ref={listRef}
            onMouseDown={(event) => event.preventDefault()}
          >
            {mode === 'proposals'
              ? hitIds.map((id, i) => {
                  const eip = byId.get(id)
                  if (!eip) return null
                  return (
                    <li
                      key={id}
                      role="option"
                      aria-selected={i === activeIndex}
                      className={i === activeIndex ? 'sb-row sb-active' : 'sb-row'}
                      onClick={() => selectProposal(id)}
                      onMouseMove={() => {
                        if (activeIndex !== i) setActiveIndex(i)
                      }}
                    >
                      <span className="sb-badge">
                        {eip.source === 'erc' ? 'ERC' : 'EIP'}-{eip.id}
                      </span>
                      <span className="sb-title">{eip.title}</span>
                      <span className="sb-dot" style={{ background: STATUS_COLORS[eip.status] }} />
                      <span className="sb-status">{eip.status}</span>
                    </li>
                  )
                })
              : authorHits.map((author, i) => (
                  <li
                    key={author.key}
                    role="option"
                    aria-selected={i === activeIndex}
                    className={i === activeIndex ? 'sb-row sb-active' : 'sb-row'}
                    onClick={() => selectAuthor(author.key)}
                    onMouseMove={() => {
                      if (activeIndex !== i) setActiveIndex(i)
                    }}
                  >
                    <span className="sb-author-name">{author.name}</span>
                    {author.handle && <span className="sb-author-handle">@{author.handle}</span>}
                    <span className="sb-author-count">{author.proposalIds.length}</span>
                  </li>
                ))}
          </ul>
        ) : (
          <div className="sb-dropdown sb-empty" onMouseDown={(event) => event.preventDefault()}>
            No matches
          </div>
        ))}
    </div>
  )
}
