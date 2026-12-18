// Pure functions over a feature map: index it, work out each block's status,
// and pick what one level of the map shows.
import type { Block, FeatureMap, Status } from '../types'

export type Index = {
  byId: Map<string, Block>
  children: Map<string | null, string[]>
  ancestors: (id: string) => string[]
  subtree: (id: string) => string[]
  filesOf: (id: string) => string[]
}

// One button on the map: a feature (depth 1) or a part of one (depth 2).
export type MapNode = {
  id: string
  block: Block
  parent: string | null
  depth: 1 | 2
  status: Status
  files: number
  kids: number
}
export type MapLink = { a: string; b: string; weight: number }
export type Level = { nodes: MapNode[]; links: MapLink[] }
export type Connection = {
  id: string
  dir: 'uses' | 'used-by' | 'both'
  weight: number
}

export const STATUS_COLOR: Record<Status, string> = {
  working: '#22c55e',
  untested: '#eab308',
  broken: '#ef4444',
}
export const STATUS_WORD: Record<Status, string> = {
  working: 'working',
  untested: 'needs testing',
  broken: 'broken',
}

export function indexMap(map: FeatureMap): Index {
  const byId = new Map(map.blocks.map(b => [b.id, b]))
  const children = new Map<string | null, string[]>()
  for (const b of map.blocks) {
    const parent = b.parent ?? null
    const list = children.get(parent) ?? []
    list.push(b.id)
    children.set(parent, list)
  }
  const memo = new Map<string, string[]>()
  const ancestors = (id: string): string[] => {
    const known = memo.get(id)
    if (known) return known
    const out: string[] = []
    let cur = byId.get(id)
    // A parent cycle in a hand-edited map must not hang the pane.
    while (cur && !out.includes(cur.id)) {
      out.unshift(cur.id)
      cur = cur.parent ? byId.get(cur.parent) : undefined
    }
    memo.set(id, out)
    return out
  }
  const subtree = (id: string) =>
    map.blocks.filter(b => ancestors(b.id).includes(id)).map(b => b.id)
  const filesOf = (id: string) =>
    subtree(id).flatMap(x => byId.get(x)?.files ?? [])

  return { byId, children, ancestors, subtree, filesOf }
}

// A block's status with its sub-blocks rolled up: one broken part makes it
// broken, one untested part keeps it from being green. A block that only
// groups others (no files of its own) takes its parts' status.
export function statusOf(idx: Index, ids: string[]): Status {
  let worst: Status = 'working'
  let counted = 0
  for (const id of ids) {
    const block = idx.byId.get(id)
    if (!block) continue
    const isGroupOnly =
      block.files.length === 0 && (idx.children.get(id) ?? []).length > 0
    if (isGroupOnly) continue
    counted++
    const own = block.status ?? 'untested'
    if (own === 'broken') return 'broken'
    if (own === 'untested') worst = 'untested'
  }

  return counted === 0 ? 'untested' : worst
}

// What the map shows under `view` (null: the whole project): its blocks, each
// followed by its own blocks, and the imports that link any two of them.
export function computeLevel(
  map: FeatureMap,
  idx: Index,
  view: string | null,
): Level {
  const make = (id: string, parent: string | null, depth: 1 | 2): MapNode | null => {
    const block = idx.byId.get(id)
    if (!block) return null

    return {
      id,
      block,
      parent,
      depth,
      status: statusOf(idx, idx.subtree(id)),
      files: idx.filesOf(id).length,
      kids: (idx.children.get(id) ?? []).length,
    }
  }
  const nodes: MapNode[] = []
  for (const id of idx.children.get(view) ?? []) {
    const node = make(id, null, 1)
    if (!node) continue
    nodes.push(node)
    for (const kid of idx.children.get(id) ?? []) {
      const sub = make(kid, id, 2)
      if (sub) nodes.push(sub)
    }
  }

  // Where a block shows at this level: itself, or the button that holds it.
  const base = view ? idx.ancestors(view) : []
  const shown = (id: string): string | null => {
    const a = idx.ancestors(id)
    for (let i = 0; i < base.length; i++) if (a[i] !== base[i]) return null
    const rel = a.slice(base.length)

    return rel[Math.min(rel.length, 2) - 1] ?? null
  }
  const links = new Map<string, MapLink>()
  for (const e of map.edges) {
    const a = shown(e.from)
    const b = shown(e.to)
    if (!a || !b || a === b) continue
    if (idx.byId.get(a)?.parent === b || idx.byId.get(b)?.parent === a) continue
    const [x, y] = a < b ? [a, b] : [b, a]
    const key = `${x}|${y}`
    const cur = links.get(key) ?? { a: x, b: y, weight: 0 }
    cur.weight += e.weight || 1
    links.set(key, cur)
  }

  return { nodes, links: [...links.values()] }
}

// Connections of a block's subtree, each lifted to the top-most outside block.
export function connectionsOf(
  map: FeatureMap,
  idx: Index,
  id: string,
): Connection[] {
  const inside = (x: string) => idx.ancestors(x).includes(id)
  const parentPath = idx.ancestors(id).slice(0, -1)
  const lift = (x: string) => {
    const a = idx.ancestors(x)
    let k = 0
    while (k < parentPath.length && a[k] === parentPath[k]) k++

    return a[k] ?? x
  }
  const out = new Map<string, Connection>()
  for (const e of map.edges) {
    const fromIn = inside(e.from)
    const toIn = inside(e.to)
    if (fromIn === toIn) continue
    const other = lift(fromIn ? e.to : e.from)
    const dir = fromIn ? 'uses' : 'used-by'
    const cur = out.get(other) ?? { id: other, dir, weight: 0 }
    if (cur.dir !== dir) cur.dir = 'both'
    cur.weight += e.weight || 1
    out.set(other, cur)
  }

  return [...out.values()].sort((a, b) => b.weight - a.weight)
}

// How many buttons are in each state; a feature with parts is their sum.
export function tally(level: Level): Record<Status, number> {
  const count: Record<Status, number> = { working: 0, untested: 0, broken: 0 }
  for (const n of level.nodes) {
    if (n.depth === 1 && level.nodes.some(k => k.parent === n.id)) continue
    count[n.status]++
  }

  return count
}

// What Claude reads beside each prompt while a block is focused: where to
// start, what the block touches, and the rules of staying inside it.
export function contextPack(map: FeatureMap, idx: Index, id: string): string | null {
  const block = idx.byId.get(id)
  if (!block) return null
  const inside = new Set(idx.subtree(id))
  const files = idx.filesOf(id)
  const path = idx.ancestors(id).map(x => idx.byId.get(x)?.name ?? x).join(' → ')
  const lines = [
    `## CodeBlocks focus: ${path} (\`${id}\`)`,
    block.summary ?? '',
    `Status: ${STATUS_WORD[statusOf(idx, [...inside])]}`,
    '',
    `Files in this block (${files.length}):`,
    ...files.slice(0, 80).map(f => `- ${f}`),
  ]
  if (files.length > 80) lines.push(`- and ${files.length - 80} more in .codeblocks/map.json`)
  const entry = [...inside].flatMap(x => idx.byId.get(x)?.entrypoints ?? [])
  if (entry.length > 0) lines.push('', 'Entrypoints:', ...entry.map(x => `- ${x}`))

  const links = new Map<string, { dir: string; other: string; via: string[] }>()
  for (const e of map.edges) {
    const fromIn = inside.has(e.from)
    const toIn = inside.has(e.to)
    if (fromIn === toIn) continue
    const other = fromIn ? e.to : e.from
    const dir = fromIn ? 'uses' : 'is used by'
    const cur = links.get(`${dir}|${other}`) ?? { dir, other, via: [] }
    for (const v of e.via ?? []) if (cur.via.length < 3) cur.via.push(`${v.from} → ${v.to}`)
    links.set(`${dir}|${other}`, cur)
  }
  if (links.size > 0) {
    lines.push('', 'Connections (check these before finishing):')
    for (const link of links.values()) {
      const name = idx.byId.get(link.other)?.name ?? link.other
      lines.push(
        `- ${link.dir} ${name} (\`${link.other}\`)${link.via.length ? ` via ${link.via.join('; ')}` : ''}`,
      )
    }
  }
  lines.push(
    '',
    'Rules: start from these files instead of searching the project, and work inside this block.',
    'Read connected files to check the other side of each connection.',
    'Editing a file of an unrelated block asks the user first; say why you need it.',
    'When you finish or test something here, call the update_blocks tool with what you did.',
  )

  return lines.filter((l, i, all) => !(l === '' && all[i - 1] === '')).join('\n')
}

// Whether editing `file` fits the focused block: its own files, a block it is
// connected to, or a new file beside its own. Else the name of whose it is.
export function outsideFocus(
  map: FeatureMap,
  idx: Index,
  focus: string,
  file: string,
): string | null {
  const inside = new Set(idx.subtree(focus))
  if (inside.size === 0) return null
  const owner = map.blocks.find(b => b.files.includes(file))
  if (!owner) {
    const dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '.')
    const folders = new Set(idx.filesOf(focus).map(dirOf))

    return folders.has(dirOf(file)) ? null : 'no block yet (a new file in another folder)'
  }
  if (inside.has(owner.id)) return null
  for (const e of map.edges) {
    if (inside.has(e.from) && e.to === owner.id) return null
    if (inside.has(e.to) && e.from === owner.id) return null
  }

  return idx.ancestors(owner.id).map(x => idx.byId.get(x)?.name ?? x).join(' → ')
}

// Where a block's notes are kept, relative to the project.
export const noteFile = (id: string) =>
  `.codeblocks/notes/${id.replace(/[^A-Za-z0-9._-]/g, '_')}.md`

const NOTE_CAP = 6000
const INDEX_LINE = 140

// What Claude is handed the first time it opens a file of a block: where it
// is, what the block is tied to, and the notes kept for it.
export function arrivalNote(
  map: FeatureMap,
  idx: Index,
  id: string,
  notes: string | undefined,
): string | null {
  const block = idx.byId.get(id)
  if (!block) return null
  const path = idx.ancestors(id).map(x => idx.byId.get(x)?.name ?? x).join(' → ')
  const ties = connectionsOf(map, idx, id)
  const names = (list: Connection[]) =>
    list.map(c => idx.byId.get(c.id)?.name ?? c.id).join(', ') || 'nothing else'
  const kept = (notes ?? '').trim()
  const lines = [
    `[CodeBlocks] You are now in the feature "${path}" (\`${id}\`), status: ${STATUS_WORD[statusOf(idx, idx.subtree(id))]}.`,
    block.summary ?? '',
    `Relies on: ${names(ties.filter(c => c.dir !== 'used-by'))}. Changing it affects: ${names(ties.filter(c => c.dir !== 'uses'))}.`,
    `Notes kept for this feature (${noteFile(id)}):`,
    kept === ''
      ? 'None yet.'
      : kept.length > NOTE_CAP
        ? `${kept.slice(0, NOTE_CAP)}\n… (cut here; the rest is in the file)`
        : kept,
    'If you learn something worth keeping about this feature (how it works, a trap, a decision), save it with the update_blocks tool\'s "learned" field.',
  ]

  return lines.filter(l => l !== '').join('\n')
}

// The overarching file: every feature in a line, so Claude can go straight
// to the one it needs. It names no status, so it reads the same all session.
export function featureIndex(map: FeatureMap, idx: Index): string {
  const line = (id: string, indent: string) => {
    const b = idx.byId.get(id)
    if (!b) return []
    // One whole sentence, or a cut at a word with a mark: never mid-word.
    const whole = (b.summary ?? '').replace(/\s+/g, ' ').trim()
    const sentence = /^.*?[.!?](?=\s|$)/.exec(whole)?.[0] ?? whole
    const summary =
      sentence.length <= INDEX_LINE
        ? sentence
        : `${sentence.slice(0, sentence.lastIndexOf(' ', INDEX_LINE))}…`

    return [`${indent}- ${b.name} (\`${b.id}\`)${summary ? `: ${summary}` : ''}`]
  }
  const rows: string[] = []
  for (const id of idx.children.get(null) ?? []) {
    rows.push(...line(id, ''))
    for (const kid of idx.children.get(id) ?? []) rows.push(...line(kid, '  '))
  }

  return [
    '# CodeBlocks: the features of this project',
    'This project is mapped into features. You do not need to read about them up front: the first time you open a file of a feature with the Read tool, its notes are handed to you beside the file. To go straight to a feature, open its files (listed per feature in .codeblocks/map.json); its notes live in .codeblocks/notes/<feature id>.md.',
    ...rows.slice(0, 80),
    ...(rows.length > 80 ? [`- and ${rows.length - 80} more in .codeblocks/map.json`] : []),
  ].join('\n')
}

// The brief a test agent gets for one block: what to check, how to prove it,
// and how to report. `guide` is the project's own testing note, if any.
export function testBrief(map: FeatureMap, idx: Index, id: string, guide: string): string | null {
  const block = idx.byId.get(id)
  if (!block) return null
  const path = idx.ancestors(id).map(x => idx.byId.get(x)?.name ?? x).join(' → ')
  const parts = idx
    .subtree(id)
    .map(x => idx.byId.get(x))
    .filter((b): b is Block => b !== undefined && b.files.length > 0)
  const entry = idx.subtree(id).flatMap(x => idx.byId.get(x)?.entrypoints ?? [])
  const lines = [
    `Test one feature of this project and record the result. The feature is "${path}" (\`${id}\`).`,
    block.summary ?? '',
    '',
    'What to test, part by part (record a result for each id):',
    ...parts.flatMap(p => [
      `- ${p.name} (\`${p.id}\`)`,
      ...p.files.slice(0, 40).map(f => `    ${f}`),
    ]),
    ...(entry.length ? ['', `Entrypoints: ${entry.join(', ')}`] : []),
    ...(guide.trim() ? ['', 'How this project is tested (from .codeblocks/notes/testing.md):', guide.trim().slice(0, 3000)] : []),
    '',
    'How to work:',
    '1. Open the files with the Read tool: the notes kept for this feature arrive with the first file, and may already say how it is tested.',
    '2. Find how to prove it works: existing tests that cover these files, the project\'s test command, or failing those, running the feature itself.',
    '3. Run that and read the output.',
    '4. Record the result with the tool `mcp__codeblocks-pane__update_blocks` (if it is not loaded, load it first with ToolSearch, query `select:mcp__codeblocks-pane__update_blocks`): one update per part id above, each with a `status` and a one-line `note` naming what you ran and what it showed. Put the command that tests it in `learned`, so the next test is quicker.',
    '',
    'Rules:',
    '- "working" only when you ran something and saw it pass. Reading the code and judging it right is not a test.',
    '- "broken" when a test fails or the feature errors: the note carries the command and the error.',
    '- If nothing can be run (no tests, no way to start it), record "untested" with a note that begins "Could not test:" and says why. Do not guess a colour.',
    '- Do not change the feature\'s code, and do not fix what fails: report it. Do not edit any file in the project.',
    '- Other agents may be testing other features at the same time: run tests scoped to this feature where you can, and do not stop or restart processes you did not start.',
    '- End with one line saying what you recorded.',
  ]

  return lines.filter((l, i, all) => !(l === '' && all[i - 1] === '')).join('\n')
}
