import { useMemo } from 'react'
import type { Eip } from '../types'
import type { LearningIndex, LearningInfo, LearningTrack } from '../lib/learning'
import { DIFFICULTY_COLORS, DIFFICULTY_LABELS, knowledgeFor } from '../lib/learning'
import { STATUS_COLORS } from '../lib/graphStyle'
import { setManyRead, toggleRead, useReadIds } from '../lib/progress'
import './LearnPanel.css'

export interface LearnPanelProps {
  /** The focused proposal (the learning goal), or null. */
  eip: Eip | null
  eips: Eip[]
  learningIndex: LearningIndex
  /** Prerequisites-first reading path ending at the goal (or a track's steps). */
  path: number[]
  /** Set when a curated track is active, otherwise null. */
  track: LearningTrack | null
  /** Opens the actual proposal in the spec reader ("go into the proposal itself"). */
  onOpenProposal: (id: number) => void
}

function designationOf(eip: Eip): string {
  return `${eip.source === 'erc' ? 'ERC' : 'EIP'}-${eip.id}`
}

/** One factor row in the difficulty explainer, plus the human sentence. */
interface DifficultyReadout {
  sentence: string
  factors: { label: string; value: string }[]
}

function difficultyReadout(info: LearningInfo): DifficultyReadout {
  const label = DIFFICULTY_LABELS[info.level]
  const words = info.specWords
  const factors: { label: string; value: string }[] = [
    { label: 'Prerequisite depth', value: String(info.depth) },
    { label: 'Prerequisites to read first', value: String(info.totalPrereqs) },
    { label: 'Direct prerequisites', value: String(info.directPrereqs) },
  ]
  if (words > 0) {
    factors.push({ label: 'Spec length', value: `~${words.toLocaleString('en-US')} words` })
  }

  // Prerequisite clauses pair with "sits on"; the spec-length clause pairs with
  // "has", so the sentence stays grammatical when only one of them is present.
  const prereqParts: string[] = []
  if (info.depth > 0) {
    prereqParts.push(
      `a chain of ${info.depth} prerequisite ${info.depth === 1 ? 'level' : 'levels'}`,
    )
  }
  if (info.totalPrereqs > 0) {
    prereqParts.push(
      `${info.totalPrereqs} ${info.totalPrereqs === 1 ? 'proposal' : 'proposals'} to learn first`,
    )
  }
  const specPart = words > 0 ? `a roughly ${words.toLocaleString('en-US')}-word spec` : null

  let sentence: string
  if (prereqParts.length > 0) {
    const prereqClause =
      prereqParts.length === 1
        ? `It sits on ${prereqParts[0]}`
        : `It sits on ${prereqParts[0]}, with ${prereqParts.slice(1).join(', ')}`
    sentence = specPart
      ? `${label}. ${prereqClause}, and has ${specPart}.`
      : `${label}. ${prereqClause}.`
  } else if (specPart) {
    sentence = `${label}. It has no prerequisites here, just ${specPart}.`
  } else {
    sentence = `${label}. It stands on its own with no prerequisites in this dataset.`
  }
  return { sentence, factors }
}

export default function LearnPanel({
  eip,
  eips,
  learningIndex,
  path,
  track,
  onOpenProposal,
}: LearnPanelProps) {
  const byId = useMemo(() => new Map(eips.map((e) => [e.id, e])), [eips])
  const readIds = useReadIds()

  // The goal is the track's final step when a track is active, otherwise the
  // focused proposal. Fall back to the last resolvable id on the path.
  const goalId = useMemo(() => {
    if (track) {
      for (let i = path.length - 1; i >= 0; i -= 1) {
        if (byId.has(path[i])) return path[i]
      }
      return null
    }
    return eip ? eip.id : null
  }, [track, path, byId, eip])

  const goalEip = goalId !== null ? (byId.get(goalId) ?? null) : null
  const goalInfo = goalId !== null ? (learningIndex.byId.get(goalId) ?? null) : null

  // Resolved, ordered steps for the reading path. Ids missing from the dataset
  // are skipped so the story never points at a proposal we cannot open.
  const steps = useMemo(
    () =>
      path
        .map((id) => byId.get(id))
        .filter((e): e is Eip => e !== undefined),
    [path, byId],
  )

  if (!eip && !track) {
    return (
      <div className="lp lp-empty">
        <span className="lp-empty-glyph" aria-hidden="true">
          ⇲
        </span>
        <h2>No reading path yet</h2>
        <p>
          Pick a node in the learning tree, or choose a guided track, to see a prerequisites-first
          reading path from easy foundations up to your goal.
        </p>
      </div>
    )
  }

  const readout = goalInfo ? difficultyReadout(goalInfo) : null
  const knowledge = goalEip && goalInfo ? knowledgeFor(goalEip, goalInfo) : []
  const foundational = steps.length <= 1

  const goalRead = goalId !== null && readIds.has(goalId)
  const stepReadCount = steps.reduce((n, step) => n + (readIds.has(step.id) ? 1 : 0), 0)
  const allStepsRead = steps.length > 0 && stepReadCount === steps.length
  const progressPct = steps.length > 0 ? Math.round((stepReadCount / steps.length) * 100) : 0

  return (
    <div className="lp">
      <div className="lp-scroll">
        {track ? (
          <header className="lp-head">
            <span className="lp-tag">Guided track</span>
            <h2 className="lp-title">{track.title}</h2>
            <p className="lp-track-desc">{track.description}</p>
            {goalEip && (
              <div className="lp-goal-line">
                Goal: <span className="lp-goal-designation">{designationOf(goalEip)}</span>{' '}
                {goalEip.title}
              </div>
            )}
          </header>
        ) : (
          goalEip && (
            <header className="lp-head">
              <div className="lp-chips">
                <span className="lp-designation">{designationOf(goalEip)}</span>
                {goalInfo && (
                  <span
                    className="lp-chip lp-diff-badge"
                    style={{
                      color: DIFFICULTY_COLORS[goalInfo.level],
                      background: `${DIFFICULTY_COLORS[goalInfo.level]}1f`,
                      borderColor: `${DIFFICULTY_COLORS[goalInfo.level]}59`,
                    }}
                  >
                    <span
                      className="lp-diff-dot"
                      style={{ background: DIFFICULTY_COLORS[goalInfo.level] }}
                    />
                    {DIFFICULTY_LABELS[goalInfo.level]}
                  </span>
                )}
                <span
                  className="lp-chip lp-status-chip"
                  style={{
                    color: STATUS_COLORS[goalEip.status],
                    background: `${STATUS_COLORS[goalEip.status]}1f`,
                    borderColor: `${STATUS_COLORS[goalEip.status]}59`,
                  }}
                >
                  {goalEip.status}
                </span>
              </div>
              <h2 className="lp-title">{goalEip.title}</h2>
            </header>
          )
        )}

        {goalEip && (
          <div className="lp-goal-actions">
            <button
              type="button"
              className="lp-open-btn"
              onClick={() => onOpenProposal(goalEip.id)}
            >
              Open the proposal ↗
            </button>
            <button
              type="button"
              className={goalRead ? 'lp-read-btn is-read' : 'lp-read-btn'}
              onClick={() => toggleRead(goalEip.id)}
              aria-pressed={goalRead}
            >
              {goalRead ? '✓ Read' : 'Mark as read'}
            </button>
          </div>
        )}

        {readout && (
          <section className="lp-section">
            <h3 className="lp-section-head">How hard is this to learn</h3>
            <p className="lp-explainer">{readout.sentence}</p>
            <div className="lp-factors">
              {readout.factors.map((factor) => (
                <span key={factor.label} className="lp-factor">
                  <span className="lp-factor-label">{factor.label}</span>
                  <span className="lp-factor-value">{factor.value}</span>
                </span>
              ))}
            </div>
          </section>
        )}

        {knowledge.length > 0 && (
          <section className="lp-section">
            <h3 className="lp-section-head">Before you start, be comfortable with</h3>
            <ul className="lp-knowledge">
              {knowledge.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </section>
        )}

        <section className="lp-section">
          <h3 className="lp-section-head">
            {track ? 'Reading path' : 'Reading path (easy to hard)'}
          </h3>
          {foundational && (
            <p className="lp-note">
              This is a foundational proposal with no prerequisites here. It is a good starting
              point.
            </p>
          )}
          {steps.length > 0 && (
            <div className="lp-progress">
              <div className="lp-progress-bar">
                <div className="lp-progress-fill" style={{ width: `${progressPct}%` }} />
              </div>
              <div className="lp-progress-row">
                <span className="lp-progress-label">
                  {stepReadCount} of {steps.length} read
                </span>
                <button
                  type="button"
                  className="lp-progress-btn"
                  onClick={() =>
                    setManyRead(
                      steps.map((s) => s.id),
                      !allStepsRead,
                    )
                  }
                >
                  {allStepsRead ? 'Reset path' : 'Mark all read'}
                </button>
              </div>
            </div>
          )}
          <ol className="lp-path">
            {steps.map((step, index) => {
              const info = learningIndex.byId.get(step.id)
              const color = info ? DIFFICULTY_COLORS[info.level] : STATUS_COLORS[step.status]
              const isGoal = step.id === goalId
              const stepRead = readIds.has(step.id)
              const cls = ['lp-step']
              if (isGoal) cls.push('lp-step-goal')
              if (stepRead) cls.push('lp-step-read')
              return (
                <li key={step.id} className={cls.join(' ')}>
                  <label
                    className="lp-step-check"
                    title={stepRead ? 'Mark as unread' : 'Mark as read'}
                  >
                    <input
                      type="checkbox"
                      checked={stepRead}
                      onChange={() => toggleRead(step.id)}
                    />
                    <span className="lp-step-num" style={{ borderColor: color }} aria-hidden="true">
                      {stepRead ? '✓' : index + 1}
                    </span>
                  </label>
                  <button
                    type="button"
                    className="lp-step-btn"
                    title={`Open ${designationOf(step)}: ${step.title}`}
                    onClick={() => onOpenProposal(step.id)}
                  >
                    <span className="lp-step-body">
                      <span className="lp-step-top">
                        <span className="lp-step-designation">{designationOf(step)}</span>
                        {isGoal && <span className="lp-step-goal-tag">Goal</span>}
                        <span className="lp-step-title">{step.title}</span>
                      </span>
                      <span className="lp-step-meta">
                        <span className="lp-step-dot" style={{ background: color }} />
                        {info && <span className="lp-step-diff">{DIFFICULTY_LABELS[info.level]}</span>}
                        <span className="lp-step-status">{step.status}</span>
                        <span className="lp-step-open" aria-hidden="true">
                          Open ↗
                        </span>
                      </span>
                    </span>
                  </button>
                </li>
              )
            })}
          </ol>
        </section>
      </div>
    </div>
  )
}
