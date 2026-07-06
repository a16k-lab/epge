import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, MouseEvent } from 'react'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import type { Eip } from '../types'
import type { AuthorIndex } from '../lib/authors'
import type { LearningIndex } from '../lib/learning'
import { answerQuestion, type QaContext } from '../lib/qa'
import './AskPanel.css'

export interface AskPanelProps {
  eips: Eip[]
  requiredBy: Map<number, number[]>
  authorIndex: AuthorIndex
  learningIndex: LearningIndex
  onSelect: (id: number) => void
  onSelectAuthor: (key: string) => void
}

const EXAMPLE_QUESTIONS = [
  'What is EIP-4844?',
  'Which proposals depend on EIP-1559?',
  'What did Jack Boyuan Xu (@boyuanx) contribute?',
  'What is the difference between ERC-20 and ERC-721?',
  'How does account abstraction work?',
]

const EIP_REF_PATTERN = /\b(EIP|ERC)[-\s]?(\d{1,5})\b/gi
const SKIP_TAGS = new Set(['A', 'CODE', 'PRE'])

function isInsideSkipped(node: Node, root: Node): boolean {
  let current: Node | null = node.parentNode
  while (current && current !== root) {
    if (current.nodeType === Node.ELEMENT_NODE && SKIP_TAGS.has((current as Element).tagName)) {
      return true
    }
    current = current.parentNode
  }
  return false
}

/** Turns bare EIP-N / ERC-N text into <a data-eip="N"> anchors for known ids. */
function linkifyEipRefs(root: DocumentFragment, knownIds: Set<number>): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const textNodes: Text[] = []
  let node: Node | null
  while ((node = walker.nextNode())) {
    const text = node as Text
    if (!text.nodeValue || !/\d/.test(text.nodeValue)) continue
    if (isInsideSkipped(text, root)) continue
    textNodes.push(text)
  }
  for (const text of textNodes) {
    const value = text.nodeValue ?? ''
    EIP_REF_PATTERN.lastIndex = 0
    let match: RegExpExecArray | null
    let last = 0
    let fragment: DocumentFragment | null = null
    while ((match = EIP_REF_PATTERN.exec(value))) {
      const id = Number(match[2])
      if (!knownIds.has(id)) continue
      fragment = fragment ?? document.createDocumentFragment()
      if (match.index > last) fragment.appendChild(document.createTextNode(value.slice(last, match.index)))
      const anchor = document.createElement('a')
      anchor.setAttribute('data-eip', String(id))
      anchor.className = 'ask-ref'
      anchor.textContent = match[0]
      fragment.appendChild(anchor)
      last = match.index + match[0].length
    }
    if (fragment) {
      if (last < value.length) fragment.appendChild(document.createTextNode(value.slice(last)))
      text.parentNode?.replaceChild(fragment, text)
    }
  }
}

/** Markdown -> sanitized HTML with proposal refs linkified and external links hardened. */
function renderAnswerHtml(markdown: string, knownIds: Set<number>): string {
  const raw = marked.parse(markdown, { gfm: true, async: false })
  const clean = DOMPurify.sanitize(raw, { ADD_ATTR: ['data-author-key', 'data-eip'] })
  const template = document.createElement('template')
  template.innerHTML = clean
  linkifyEipRefs(template.content, knownIds)
  // Proposal/author anchors carry no href, so without an explicit role and
  // tabindex they are unreachable and inert for keyboard users.
  for (const anchor of Array.from(
    template.content.querySelectorAll('a[data-eip], a[data-author-key]'),
  )) {
    anchor.setAttribute('role', 'link')
    anchor.setAttribute('tabindex', '0')
  }
  for (const anchor of Array.from(template.content.querySelectorAll('a[href]'))) {
    const href = anchor.getAttribute('href') ?? ''
    if (/^https?:\/\//i.test(href)) {
      anchor.setAttribute('target', '_blank')
      anchor.setAttribute('rel', 'noopener noreferrer')
    }
  }
  return template.innerHTML
}

interface AskResult {
  question: string
  html: string
  citations: number[]
}

export default function AskPanel({
  eips,
  requiredBy,
  authorIndex,
  learningIndex,
  onSelect,
  onSelectAuthor,
}: AskPanelProps) {
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<AskResult | null>(null)
  // Monotonic token: only the latest request may publish state (also unmount guard).
  const requestRef = useRef(0)

  const ctx: QaContext = useMemo(
    () => ({ eips, requiredBy, authorIndex, learningIndex }),
    [eips, requiredBy, authorIndex, learningIndex],
  )
  const knownIds = useMemo(() => new Set(eips.map((e) => e.id)), [eips])
  const byId = useMemo(() => new Map(eips.map((e) => [e.id, e] as const)), [eips])

  useEffect(
    () => () => {
      requestRef.current += 1
    },
    [],
  )

  const ask = useCallback(
    (raw: string) => {
      const question = raw.trim()
      if (!question) return
      const token = ++requestRef.current
      setBusy(true)
      setError(null)
      answerQuestion(question, ctx)
        .then((answer) => {
          if (requestRef.current !== token) return
          setResult({
            question,
            html: renderAnswerHtml(answer.markdown, knownIds),
            citations: [...new Set(answer.citations)].filter((id) => knownIds.has(id)),
          })
          setBusy(false)
        })
        .catch((err: unknown) => {
          if (requestRef.current !== token) return
          setError(err instanceof Error ? err.message : String(err))
          setBusy(false)
        })
    },
    [ctx, knownIds],
  )

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      if (!busy) ask(draft)
    }
  }

  /** Follows a proposal/author reference anchor; true when it was one. */
  const activateAnchor = useCallback(
    (anchor: HTMLAnchorElement): boolean => {
      const eipAttr = anchor.getAttribute('data-eip')
      if (eipAttr) {
        const id = Number(eipAttr)
        if (Number.isFinite(id)) onSelect(id)
        return true
      }
      const authorKey = anchor.getAttribute('data-author-key')
      if (authorKey) {
        onSelectAuthor(authorKey)
        return true
      }
      return false
    },
    [onSelect, onSelectAuthor],
  )

  const handleAnswerClick = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      const anchor = (event.target as HTMLElement).closest('a')
      if (anchor && activateAnchor(anchor)) event.preventDefault()
    },
    [activateAnchor],
  )

  const handleAnswerKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      const target = event.target as HTMLElement
      if (target.tagName !== 'A') return
      if (activateAnchor(target as HTMLAnchorElement)) event.preventDefault()
    },
    [activateAnchor],
  )

  return (
    <div className="ask">
      <p className="ask-intro">
        Ask about proposals, dependencies, authors, or concepts. Answered locally from the specs:
        no AI service, no key.
      </p>
      <div className="ask-form">
        <textarea
          rows={3}
          value={draft}
          placeholder='e.g. "Which proposals depend on EIP-1559?"'
          aria-label="Your question"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={handleKeyDown}
        />
        <div className="ask-controls">
          <button
            type="button"
            className="btn"
            disabled={busy || !draft.trim()}
            onClick={() => ask(draft)}
          >
            Ask
          </button>
          {busy ? (
            <span className="ask-status">searching specs...</span>
          ) : (
            <span className="ask-hint">Enter to ask, Shift+Enter for a new line</span>
          )}
        </div>
      </div>

      {error && <div className="ask-error">{error}</div>}

      {result && (
        <div className="ask-result">
          <div className="ask-qecho">{result.question}</div>
          <div
            className="ask-md"
            onClick={handleAnswerClick}
            onKeyDown={handleAnswerKeyDown}
            dangerouslySetInnerHTML={{ __html: result.html }}
          />
          {result.citations.length > 0 && (
            <div className="ask-sources">
              <span className="ask-sources-label">Sources:</span>
              {result.citations.map((id) => {
                const eip = byId.get(id)
                if (!eip) return null
                return (
                  <button
                    key={id}
                    type="button"
                    className="chip clickable"
                    title={eip.title}
                    onClick={() => onSelect(id)}
                  >
                    {eip.source === 'erc' ? 'ERC' : 'EIP'}-{id}
                  </button>
                )
              })}
            </div>
          )}
        </div>
      )}

      {!result && !busy && (
        <div className="ask-examples">
          <span className="ask-examples-label">Try one of these</span>
          {EXAMPLE_QUESTIONS.map((question) => (
            <button
              key={question}
              type="button"
              className="btn-ghost ask-example"
              onClick={() => {
                setDraft(question)
                ask(question)
              }}
            >
              {question}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
