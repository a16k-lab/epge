import { useSyncExternalStore } from 'react'

// Tracks which proposals the user has marked as read. Persisted to
// localStorage so it survives reloads, and kept in sync across browser tabs
// via the storage event. The snapshot is an immutable Set whose identity only
// changes on an actual change, so useSyncExternalStore does not loop.

const STORAGE_KEY = 'epge:read'

const listeners = new Set<() => void>()

function loadFromStorage(): Set<number> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return new Set()
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return new Set()
    return new Set(parsed.filter((n): n is number => typeof n === 'number'))
  } catch {
    return new Set()
  }
}

let snapshot: Set<number> = loadFromStorage()

function persist(): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...snapshot]))
  } catch {
    // Storage unavailable (private mode, quota); progress just will not persist.
  }
}

function commit(next: Set<number>): void {
  snapshot = next
  persist()
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY) return
    // Another tab changed the set; reload and notify local subscribers.
    snapshot = loadFromStorage()
    for (const listener of listeners) listener()
  })
}

/** Current read-set snapshot (stable identity until it changes). */
export function getReadIds(): Set<number> {
  return snapshot
}

export function isRead(id: number): boolean {
  return snapshot.has(id)
}

export function setRead(id: number, read: boolean): void {
  if (read === snapshot.has(id)) return
  const next = new Set(snapshot)
  if (read) next.add(id)
  else next.delete(id)
  commit(next)
}

export function toggleRead(id: number): void {
  setRead(id, !snapshot.has(id))
}

/** Marks or unmarks many ids at once; commits only if something changed. */
export function setManyRead(ids: Iterable<number>, read: boolean): void {
  const next = new Set(snapshot)
  let changed = false
  for (const id of ids) {
    if (read && !next.has(id)) {
      next.add(id)
      changed = true
    } else if (!read && next.has(id)) {
      next.delete(id)
      changed = true
    }
  }
  if (changed) commit(next)
}

export function clearRead(): void {
  if (snapshot.size === 0) return
  commit(new Set())
}

/** Subscribes a component to the read-set; returns the current immutable Set. */
export function useReadIds(): Set<number> {
  return useSyncExternalStore(subscribe, getReadIds, getReadIds)
}
