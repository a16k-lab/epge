import type { Eip, EipDataset } from '../types'

let cache: Promise<Eip[]> | null = null

let loadedGeneratedAt: string | null = null

/** ISO timestamp of the dataset this session loaded, once available. */
export function loadedDatasetTimestamp(): string | null {
  return loadedGeneratedAt
}

async function fetchEips(): Promise<Eip[]> {
  const res = await fetch('/data/eips.json')
  if (!res.ok) {
    throw new Error(`Could not load the EIP dataset (HTTP ${res.status}).`)
  }
  const dataset = (await res.json()) as EipDataset
  loadedGeneratedAt = dataset.generatedAt
  return dataset.eips
}

/**
 * Loads and caches the generated dataset from public/data/eips.json.
 * Caches the in-flight promise (not the resolved value) so overlapping calls,
 * e.g. StrictMode's double mount, share a single fetch.
 */
export function loadEips(): Promise<Eip[]> {
  if (!cache) {
    cache = fetchEips().catch((err: unknown) => {
      cache = null
      throw err
    })
  }
  return cache
}

/** Inverts the "requires" relation: for each EIP id, which proposals require it. */
export function buildRequiredBy(eips: Eip[]): Map<number, number[]> {
  const map = new Map<number, number[]>()
  for (const eip of eips) {
    for (const req of eip.requires) {
      const list = map.get(req)
      if (list) list.push(eip.id)
      else map.set(req, [eip.id])
    }
  }
  for (const list of map.values()) list.sort((a, b) => a - b)
  return map
}

const specCache = new Map<number, Promise<string>>()

async function fetchSpec(id: number): Promise<string> {
  let res: Response
  try {
    res = await fetch(`/specs/${id}.md`)
  } catch {
    throw new Error('The spec could not be fetched. The app server may be restarting; retry in a moment.')
  }
  if (!res.ok) {
    throw new Error(`Spec for proposal ${id} is not available (HTTP ${res.status}).`)
  }
  return res.text()
}

/**
 * Fetches the full markdown spec body for one proposal from public/specs/<id>.md.
 * Caches the in-flight promise (not the resolved value) so overlapping calls,
 * e.g. StrictMode's double mount or a QA answer racing the detail panel, share
 * a single fetch.
 */
export function loadSpec(id: number): Promise<string> {
  let promise = specCache.get(id)
  if (!promise) {
    promise = fetchSpec(id).catch((err: unknown) => {
      specCache.delete(id)
      throw err
    })
    specCache.set(id, promise)
  }
  return promise
}
