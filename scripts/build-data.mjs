#!/usr/bin/env node
// Builds the app dataset from the official Ethereum proposal repositories:
//   public/data/eips.json  - metadata and relations for every proposal
//   public/specs/<id>.md   - full markdown spec body per proposal
// Re-runnable: clones fresh shallow sparse checkouts into .data-cache/.
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import matter from 'gray-matter'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CACHE_DIR = path.join(ROOT, '.data-cache')
const DATA_DIR = path.join(ROOT, 'public', 'data')
const SPECS_DIR = path.join(ROOT, 'public', 'specs')

const REPOS = [
  { name: 'EIPs', url: 'https://github.com/ethereum/EIPs.git', dirs: ['EIPS'], source: 'eip' },
  { name: 'ERCs', url: 'https://github.com/ethereum/ERCs.git', dirs: ['ERCS', 'EIPS'], source: 'erc' },
]

const STATUS_MAP = new Map([
  ['idea', 'Idea'],
  ['draft', 'Draft'],
  ['review', 'Review'],
  ['last call', 'Last Call'],
  ['final', 'Final'],
  ['stagnant', 'Stagnant'],
  ['withdrawn', 'Withdrawn'],
  ['living', 'Living'],
  ['moved', 'Moved'],
])

const CATEGORIES = new Set(['Core', 'Networking', 'Interface', 'ERC'])

function sh(cmd) {
  execSync(cmd, { stdio: ['ignore', 'inherit', 'inherit'] })
}

function shRetry(cmd, tries = 3) {
  for (let attempt = 1; ; attempt++) {
    try {
      sh(cmd)
      return
    } catch (err) {
      if (attempt >= tries) throw err
      console.warn(`git command failed (attempt ${attempt}/${tries}), retrying: ${cmd}`)
    }
  }
}

function syncRepo(repo) {
  const dest = path.join(CACHE_DIR, repo.name)
  fs.rmSync(dest, { recursive: true, force: true })
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  console.log(`Cloning ${repo.url} ...`)
  try {
    // Fast path: blobless partial clone with a sparse checkout of just the
    // proposal directories. The sparse-checkout triggers a promisor blob fetch
    // that occasionally fails on a flaky network, so retry it.
    sh(`git clone --quiet --depth 1 --filter=blob:none --sparse ${repo.url} "${dest}"`)
    shRetry(`git -C "${dest}" sparse-checkout set ${repo.dirs.join(' ')}`)
  } catch (err) {
    // Fall back to a plain depth-1 clone (no lazy blob fetch) if the partial
    // clone keeps failing. Slower, but reliable.
    console.warn(`partial clone failed for ${repo.name}; falling back to full depth-1 clone`)
    fs.rmSync(dest, { recursive: true, force: true })
    shRetry(`git clone --quiet --depth 1 ${repo.url} "${dest}"`)
  }
  return dest
}

// gray-matter handles well-formed YAML; the fallback covers files whose
// frontmatter is not valid YAML (unquoted colons in titles and similar).
function parseDoc(raw) {
  try {
    const parsed = matter(raw)
    if (parsed.data && Object.keys(parsed.data).length > 0) {
      return { data: parsed.data, content: parsed.content ?? '' }
    }
  } catch {
    // fall through to the line-based parser
  }
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/)
  if (!m) return null
  const data = {}
  let pendingKey = null
  for (const line of m[1].split(/\r?\n/)) {
    // Continuation of a block sequence (e.g. "requires:" followed by "- 20" lines).
    const seqItem = /^\s+-\s*(.+)$/.exec(line)
    if (seqItem && pendingKey) {
      if (!Array.isArray(data[pendingKey])) data[pendingKey] = []
      data[pendingKey].push(seqItem[1].trim().replace(/^["']|["']$/g, ''))
      continue
    }
    const idx = line.indexOf(':')
    if (idx <= 0) {
      pendingKey = null
      continue
    }
    const key = line.slice(0, idx).trim()
    const value = line
      .slice(idx + 1)
      .trim()
      .replace(/^["']|["']$/g, '')
    if (!key) {
      pendingKey = null
      continue
    }
    data[key] = value
    pendingKey = value === '' ? key : null
  }
  return { data, content: raw.slice(m[0].length) }
}

function normalizeRequires(value) {
  if (value == null) return []
  const parts = Array.isArray(value) ? value : String(value).split(',')
  const out = []
  for (const part of parts) {
    const n = Number(String(part).trim())
    if (Number.isInteger(n) && n > 0 && !out.includes(n)) out.push(n)
  }
  return out.sort((a, b) => a - b)
}

function normalizeStatus(value) {
  return STATUS_MAP.get(String(value ?? '').trim().toLowerCase()) ?? 'Unknown'
}

function formatDate(value) {
  if (value == null) return ''
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  return String(value).slice(0, 10)
}

function extractDescription(data, content) {
  const fromFrontmatter = String(data.description ?? '').trim()
  if (fromFrontmatter) return fromFrontmatter
  // $(?![\s\S]) anchors to the absolute end of the content; a bare $ with the
  // m flag would stop the lazy capture at the first line break.
  const m = content.match(
    /^#{1,3}\s*(?:Simple Summary|Abstract)\s*\r?\n+([\s\S]*?)(?=\r?\n#{1,3}\s|$(?![\s\S]))/m,
  )
  if (!m) return ''
  const firstParagraph = m[1].trim().split(/\r?\n\r?\n/)[0] ?? ''
  const plain = firstParagraph
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`>#]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return plain.length > 280 ? `${plain.slice(0, 277)}...` : plain
}

function collectDocs(repo, repoDir) {
  const docs = []
  for (const dir of repo.dirs) {
    // The ERCs repo also carries an EIPS/ directory with mirrors of EIP
    // documents (e.g. eip-1.md); those are EIPs, not ERCs, so the source is
    // decided by the directory a file lives in, not by the repo.
    const source = dir === 'EIPS' ? 'eip' : repo.source
    const full = path.join(repoDir, dir)
    if (!fs.existsSync(full)) continue
    for (const file of fs.readdirSync(full)) {
      const m = file.match(/^(?:eip|erc)-(\d+)\.md$/)
      if (!m) continue
      const raw = fs.readFileSync(path.join(full, file), 'utf8')
      const parsed = parseDoc(raw)
      if (!parsed) {
        console.warn(`Skipping ${repo.name}/${dir}/${file}: no frontmatter found`)
        continue
      }
      const id = Number(parsed.data.eip ?? m[1])
      if (!Number.isInteger(id) || id <= 0) continue
      const type = String(parsed.data.type ?? 'Unknown').trim() || 'Unknown'
      let category = String(parsed.data.category ?? '').trim()
      if (!CATEGORIES.has(category)) {
        category = type === 'Meta' || type === 'Informational' ? type : 'Unknown'
      }
      docs.push({
        id,
        title: String(parsed.data.title ?? `Proposal ${id}`).trim(),
        description: extractDescription(parsed.data, parsed.content),
        authors: String(parsed.data.author ?? '').trim(),
        status: normalizeStatus(parsed.data.status),
        type,
        category,
        created: formatDate(parsed.data.created),
        requires: normalizeRequires(parsed.data.requires),
        url:
          source === 'erc'
            ? `https://ercs.ethereum.org/ERCS/erc-${id}`
            : `https://eips.ethereum.org/EIPS/eip-${id}`,
        source,
        specWords: parsed.content.trim().split(/\s+/).filter(Boolean).length,
        content: parsed.content.trim(),
      })
    }
  }
  return docs
}

// When both repos carry the same number, prefer the live document over a
// "Moved" stub, then the canonically-correct repo: the ERCs repo owns ERC
// proposals, the EIPs repo owns everything else (Core, Networking, Interface,
// Meta, Informational). This keeps EIP-1 (Meta) from being mislabeled ERC-1
// just because the ERCs repo carries a reference copy of it.
function pickBetter(a, b) {
  const aMoved = a.status === 'Moved'
  const bMoved = b.status === 'Moved'
  if (aMoved !== bMoved) return aMoved ? b : a
  if (a.source !== b.source) {
    const canonical = a.category === 'ERC' ? 'erc' : 'eip'
    return a.source === canonical ? a : b
  }
  return a
}

function main() {
  const byId = new Map()
  for (const repo of REPOS) {
    const repoDir = syncRepo(repo)
    const docs = collectDocs(repo, repoDir)
    console.log(`${repo.name}: parsed ${docs.length} documents`)
    for (const doc of docs) {
      const existing = byId.get(doc.id)
      byId.set(doc.id, existing ? pickBetter(existing, doc) : doc)
    }
  }

  const eips = [...byId.values()].sort((a, b) => a.id - b.id)
  if (eips.length === 0) {
    console.error('No proposals were parsed; aborting without writing output.')
    process.exit(1)
  }

  // Write everything to a temp directory and swap it into place, so an app
  // being served during a refresh never sees a half-written specs directory.
  const specsTmp = `${SPECS_DIR}.tmp`
  const specsOld = `${SPECS_DIR}.old`
  fs.rmSync(specsTmp, { recursive: true, force: true })
  fs.mkdirSync(specsTmp, { recursive: true })
  fs.mkdirSync(DATA_DIR, { recursive: true })

  for (const eip of eips) {
    fs.writeFileSync(path.join(specsTmp, `${eip.id}.md`), `${eip.content}\n`)
  }

  fs.rmSync(specsOld, { recursive: true, force: true })
  if (fs.existsSync(SPECS_DIR)) fs.renameSync(SPECS_DIR, specsOld)
  fs.renameSync(specsTmp, SPECS_DIR)
  fs.rmSync(specsOld, { recursive: true, force: true })

  const meta = eips.map(({ content, ...rest }) => rest)
  const dataFile = path.join(DATA_DIR, 'eips.json')
  const dataTmp = `${dataFile}.tmp`
  fs.writeFileSync(dataTmp, JSON.stringify({ generatedAt: new Date().toISOString(), eips: meta }))
  fs.renameSync(dataTmp, dataFile)

  const ids = new Set(meta.map((e) => e.id))
  let edges = 0
  let dangling = 0
  for (const eip of meta) {
    for (const req of eip.requires) {
      if (ids.has(req)) edges += 1
      else dangling += 1
    }
  }
  const countBy = (key) => {
    const counts = {}
    for (const eip of meta) counts[eip[key]] = (counts[eip[key]] ?? 0) + 1
    return counts
  }
  console.log(`\nWrote ${meta.length} proposals to public/data/eips.json`)
  console.log(`Edges (requires): ${edges} resolvable, ${dangling} dangling`)
  console.log('By status:', countBy('status'))
  console.log('By category:', countBy('category'))
}

main()
