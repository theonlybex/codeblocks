// Pure functions over a feature map: index it, work out each block's status,
// and pick what one level of the map shows.
import type { Block, Check, Fault, FeatureMap, LineCount, LogEntry, Status } from '../types'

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
      ...(p.checks?.length
        ? ['    Checklist, each to be checked and reported:', ...p.checks.map((c, i) => `      ${i + 1}. ${c.text}`)]
        : []),
    ]),
    ...(entry.length ? ['', `Entrypoints: ${entry.join(', ')}`] : []),
    ...(guide.trim() ? ['', 'How this project is tested (from .codeblocks/notes/testing.md):', guide.trim().slice(0, 3000)] : []),
    '',
    'How to work:',
    '1. Open the files with the Read tool: the notes kept for this feature arrive with the first file, and may already say how it is tested.',
    '2. Find how to prove it works: existing tests that cover these files, the project\'s test command, or failing those, running the feature itself.',
    '3. Run that and read the output.',
    '4. Record the result with the tool `mcp__codeblocks-pane__update_blocks` (if it is not loaded, load it first with ToolSearch, query `select:mcp__codeblocks-pane__update_blocks`): one update per part id above, each with a `status` and a one-line `note` naming what you ran and what it showed. For a part with a checklist add `checked`: one entry per check, `{ "check": <its number>, "passed": true or false, "note": "what showed it" }`. When one shell command, run from the project root, exits 0 only if this part works, put it in `command`: CodeBlocks runs it again by itself after later changes, with no agent.',
    '',
    'Rules:',
    '- "working" only when you ran something and saw it pass. Reading the code and judging it right is not a test.',
    '- A part with a checklist is "working" only when every check passed. A check you could not verify is not passed: leave it out of `checked` and say why in the note.',
    '- "broken" when a test fails or the feature errors: the note carries the command and the error.',
    '- If nothing can be run (no tests, no way to start it), record "untested" with a note that begins "Could not test:" and says why. Do not guess a colour.',
    '- Do not change the feature\'s code, and do not fix what fails: report it. Do not edit any file in the project.',
    '- Other agents may be testing other features at the same time: run tests scoped to this feature where you can, and do not stop or restart processes you did not start.',
    '- End with one line saying what you recorded.',
  ]

  return lines.filter((l, i, all) => !(l === '' && all[i - 1] === '')).join('\n')
}

// ---- Errors ----------------------------------------------------------------

// An error found in printed output and pinned to a file of the project.
export type FoundFault = { file: string; line?: number; text: string; excerpt: string }

const FAULT_LINES = 500
const FAULT_LINE_CHARS = 400
const FAULT_REACH = 12
const FAULT_EXCERPT = 10
export const FAULTS_PER_OUTPUT = 8
// Where the text came from decides how much it takes to count as an error:
// 'failed' is the output of a command that did fail, 'quiet' the output of
// one that exited fine (a pipe can hide a failure, but most such output only
// mentions errors), 'typed' a message someone wrote.
export type FaultSource = 'failed' | 'quiet' | 'typed'
// A line a tool prints when something failed. Loose is for 'failed'; strict
// is for text that may be anything.
const LOOSE_FAULT =
  /\b(?:[A-Za-z_$][\w$.]*)?(?:Error|Exception)\b(?![-./\w])|\berror\b(?![-./\w])|^\s*(?:FAIL|FAILED|ERROR)\b|\bpanic:|\bUnhandled\b|\bnot ok\b/
const STRICT_FAULT =
  /\b(?:[A-Za-z_$][\w$.]*)?(?:Error|Exception)\s*:|\berror\s+TS\d+|\berror\[E\d+\]|^\s*error:|^\s*(?:FAIL|FAILED)\b|\bpanic:|\bUnhandled\b/
// Output that still reports failures, whatever the exit code said.
export const STILL_FAILING = /\b[1-9]\d*\s+(?:fail|failed|failing|failures?|errors?)\b/i

// Commands that look at files and run nothing: what they print is not a result.
export const LOOKS_ONLY =
  /^(?:cd\s+\S+\s*(?:&&|;)\s*)?(?:grep|rg|ag|cat|sed|head|tail|less|git|ls|find|awk|echo|diff|wc|jq|tree|stat|file)\b/

export const isTestFile = (file: string) =>
  /(^|\/)(tests?|__tests__|specs?|e2e)\//.test(file) || /[._-](test|spec)\.[a-z0-9]+$/i.test(file)

const PATH_CHAR = /[\w.\-/\\@]/
const lineAfter = (rest: string): number | undefined => {
  const m = /^(?:[:(](\d+)|", line (\d+))/.exec(rest)
  const n = m ? Number.parseInt(m[1] ?? m[2] ?? '', 10) : Number.NaN

  return Number.isFinite(n) ? n : undefined
}

// The project file a line of output names, if any: by its path from the
// project's root (bare, after "./" or after the root itself), or, failing
// that, by a path only one file of the project ends with (a tool run from a
// sub-folder prints paths from there).
function fileNamed(
  line: string,
  files: string[],
  known: Set<string>,
  root: string,
): { file: string; line?: number } | null {
  for (const file of files) {
    let from = 0
    for (;;) {
      const k = line.indexOf(file, from)
      if (k < 0) break
      from = k + 1
      const before = line.slice(0, k)
      const rest = line.slice(k + file.length)
      const next = rest[0] ?? ''
      const isWholeEnd = next === '' || (!/[\w\-/]/.test(next) && !/^\.\w/.test(rest))
      const prev = before[before.length - 1] ?? ''
      const isWholeStart =
        before === '' ||
        !PATH_CHAR.test(prev) ||
        before.endsWith(`${root}/`) ||
        /(^|[^\w.\-/\\@])\.\/$/.test(before)
      if (isWholeStart && isWholeEnd) return { file, line: lineAfter(rest) }
    }
  }
  for (const m of line.matchAll(/[\w@.\-/]*[\w\-]\.[A-Za-z0-9]{1,8}/g)) {
    const token = m[0].replace(/^\.\//, '')
    if (known.has(token) || !token.includes('/')) continue
    const ends = files.filter(f => f.endsWith(`/${token}`))
    if (ends.length === 1) {
      return { file: ends[0] as string, line: lineAfter(line.slice((m.index ?? 0) + m[0].length)) }
    }
  }

  return null
}

// A line of the program quoted inside a report: the indented line under a
// Python frame ('  File "x.py", line 3, in f'), or a row of a numbered code
// frame ("  12 |   throw new Error(...)", with or without a ">" marker).
const PYTHON_FRAME = /^\s+File ".*", line \d+/
const CODE_FRAME_ROW = /^\s*(?:>\s*)?\d+\s*\|/
const isQuotedCode = (line: string, above: string | undefined): boolean =>
  CODE_FRAME_ROW.test(line) || (/^\s/.test(line) && above !== undefined && PYTHON_FRAME.test(above))

// Reads printed output for errors that point at files of the project. Each
// error line is pinned to the nearest file named beside it: the line itself
// (a compiler), the frame under it (a JavaScript stack) or the frame above it
// (a Python traceback). An error that names no project file is left out:
// there is no telling which feature it belongs to.
export function findFaults(
  output: string,
  files: string[],
  root: string,
  source: FaultSource = 'failed',
): FoundFault[] {
  const isStrict = source !== 'failed'
  const known = new Set(files)
  // Longer paths first, so "src/a/b.ts" is not read as "a/b.ts".
  const byLength = [...files].sort((a, b) => b.length - a.length)
  const lines = output
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
    .split('\n')
    .slice(-FAULT_LINES)
    .map(l => l.replace(/\r$/, '').slice(0, FAULT_LINE_CHARS))
  const pattern = isStrict ? STRICT_FAULT : LOOSE_FAULT
  const named = lines.map(l => (l.trim() === '' ? null : fileNamed(l, byLength, known, root)))
  const found: FoundFault[] = []
  for (let j = 0; j < lines.length; j++) {
    const here = named[j]
    const text = lines[j] as string
    // A traceback quotes the code of each frame, and code names errors too
    // ("raise ValueError(...)", a comment): the report is the line that
    // follows the frames, not a line of the program.
    if (isQuotedCode(text, lines[j - 1])) continue
    // "path:12:3: message" from a command that failed is a report in itself
    // (some compilers never say "error"), unless it calls itself less.
    const isPlaced =
      source === 'failed' && here?.line !== undefined &&
      text.replace(`${root}/`, '').replace(/^\.\//, '').startsWith(here.file) &&
      !/\b(?:warning|warn|note|info|hint)\b/i.test(text)
    if (!pattern.test(text) && !isPlaced) continue
    let at = -1
    for (let d = 0; d <= FAULT_REACH && at < 0; d++) {
      if (named[j + d]) at = j + d
      else if (named[j - d]) at = j - d
    }
    const hit = at >= 0 ? named[at] : null
    if (!hit || found.some(f => f.file === hit.file)) continue
    // A search result, a log or a data file has words before its "Error:":
    // the file and line, then code; a key, then a quoted string. A report
    // starts with the error, after at most the place (pytest adds an "E").
    // A typed message is held to that only where the file shares the line.
    if (source === 'quiet' || (source === 'typed' && at === j)) {
      const bare = text.replace(`${root}/`, '').replace(hit.file, '')
      const lead = bare.slice(0, pattern.exec(bare)?.index ?? 0).replace(/^\s*E\s/, '')
      if (/[A-Za-z]/.test(lead)) continue
    }
    const first = Math.max(0, Math.min(j, at) - 1)
    const last = Math.min(lines.length, Math.max(first + FAULT_EXCERPT, Math.max(j, at) + 2))
    found.push({
      file: hit.file,
      ...(hit.line !== undefined ? { line: hit.line } : {}),
      text: (lines[j] as string).trim().replace(/\s+/g, ' ').slice(0, 240),
      excerpt: lines
        .slice(first, Math.min(last, first + FAULT_EXCERPT + 4))
        .map(l => l.slice(0, 200))
        .join('\n')
        .trim(),
    })
  }
  // A failing test names its own file too: the code it ran is the better lead.
  const inCode = found.filter(f => !isTestFile(f.file))

  return (inCode.length > 0 ? inCode : found).slice(0, FAULTS_PER_OUTPUT)
}

// ---- Report ----------------------------------------------------------------
// One page for a day: what was asked for and what it touched, what changed
// state, and where every feature stands. It is put together from the log the
// plugin keeps anyway, so it costs no model call and is never out of date.

const two = (n: number) => String(n).padStart(2, '0')
const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
// The day a moment falls on, where the person is: "2026-12-23".
export function dayOf(at: string | number): string {
  const d = new Date(at)

  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`
}
export const dayLabel = (day: string): string => {
  const [, m, d] = day.split('-').map(Number)

  return `${d} ${MONTH[(m ?? 1) - 1] ?? ''}`
}

const REPORT_TASK_CHARS = 140
const REPORT_FILES = 6

// The report for one day, as markdown. Empty when nothing was logged that day.
export function buildReport(map: FeatureMap, log: Record<string, LogEntry[]>, day: string): string {
  const idx = indexMap(map)
  const nameOf = (id: string) => idx.byId.get(id)?.name ?? id
  const entries = Object.entries(log)
    .flatMap(([id, list]) => list.filter(e => dayOf(e.at) === day).map(e => ({ id, ...e })))
    .sort((a, b) => a.at.localeCompare(b.at))
  if (entries.length === 0) return ''
  const clock = (at: string) => {
    const d = new Date(at)

    return `${two(d.getHours())}:${two(d.getMinutes())}`
  }

  // What was asked for, and the files each request touched, by feature.
  const byTask = new Map<string, Map<string, Map<string, number>>>()
  for (const e of entries) {
    if (e.kind !== 'edit' || !e.file) continue
    const task = (e.task ?? '').trim().replace(/\s+/g, ' ')
    const features = byTask.get(task) ?? new Map<string, Map<string, number>>()
    const files = features.get(e.id) ?? new Map<string, number>()
    files.set(e.file, (files.get(e.file) ?? 0) + (e.count ?? 1))
    features.set(e.id, files)
    byTask.set(task, features)
  }
  const done = [...byTask].flatMap(([task, features]) => [
    `- **${task === '' ? 'Edits with no request noted' : task.length > REPORT_TASK_CHARS ? `${task.slice(0, REPORT_TASK_CHARS - 1)}…` : task}**`,
    ...[...features].map(([id, files]) => {
      const list = [...files].slice(0, REPORT_FILES).map(([f, n]) => (n > 1 ? `${f} ×${n}` : f))
      const more = files.size > REPORT_FILES ? ` and ${files.size - REPORT_FILES} more` : ''

      return `  - ${nameOf(id)}: ${list.join(', ')}${more}`
    }),
  ])

  // What changed state, in the order it happened.
  const turns = entries
    .filter(e => e.kind === 'status' || e.kind === 'error' || e.kind === 'check')
    .map(e => `- ${clock(e.at)} · ${nameOf(e.id)} · ${e.kind === 'error' ? `Error caught: ${e.text}` : e.text}`)

  // Where each feature stands, in the order the pane shows them.
  const top = map.blocks.filter(b => (b.parent ?? null) === null)
  const insideOf = (id: string) =>
    idx.subtree(id).map(x => idx.byId.get(x)).filter((b): b is Block => b !== undefined)
  const stands = PANE_GROUPS.flatMap(group => {
    const here = top.filter(b => {
      const all = insideOf(b.id)

      return paneGroup(statusOf(idx, idx.subtree(b.id)), all.some(x => x.isNew || (x.changed?.length ?? 0) > 0)) === group
    })
    if (here.length === 0) return []
    const title = { fresh: 'New and changed', broken: 'Broken', untested: 'Needs testing', working: 'Working' }[group]

    return [
      `- **${title} (${here.length}):** ${here
        .map(b => {
          const all = insideOf(b.id)
          const lines = linesShown(sumLines(all.flatMap(x => Object.values(x.lines ?? {}))))
          const why = all.find(x => x.status === 'broken')
          const detail =
            group === 'fresh'
              ? [all.some(x => x.isNew) ? 'new' : '', lines].filter(Boolean).join(', ')
              : group === 'broken'
                ? (why?.error?.text ?? why?.statusNote ?? '')
                : ''

          return detail ? `${b.name} (${detail.slice(0, 120)})` : b.name
        })
        .join(', ')}`,
    ]
  })
  const affected = map.blocks.filter(b => (b.ripple?.length ?? 0) > 0)
  const count = (n: number, one: string, many: string) => (n === 0 ? '' : `${n} ${n === 1 ? one : many}`)
  const leftovers = [
    count(map.blocks.reduce((n, b) => n + (b.unused?.length ?? 0), 0), 'unused file', 'unused files'),
    count(map.blocks.reduce((n, b) => n + (b.unfinished?.length ?? 0), 0), 'unfinished line', 'unfinished lines'),
    count(new Set(map.blocks.flatMap(b => (b.copies ?? []).map(c => [c.file, c.other].sort().join(' ')))).size, 'copy', 'copies'),
  ].filter(Boolean)

  return [
    `# ${map.project}: ${dayLabel(day)}`,
    '',
    '## What was done',
    ...(done.length > 0 ? done : ['Nothing was edited.']),
    '',
    '## What changed state',
    ...(turns.length > 0 ? turns : ['Nothing was tested, and no error was caught.']),
    '',
    '## Where it stands',
    ...stands,
    ...(affected.length > 0
      ? [`- **May be affected (${affected.length}):** ${affected.map(b => `${b.name} (by ${(b.ripple ?? []).map(nameOf).join(', ')})`).join(', ')}`]
      : []),
    ...(leftovers.length > 0 ? [`- **Leftovers:** ${leftovers.join(', ')}`] : []),
    '',
  ].join('\n')
}

// ---- What changed ----------------------------------------------------------

export const EXPLAIN_RULES = [
  'You tell the owner of a software project what changed in one feature of it. They did not write the change and will not read the code.',
  'From the changes you are given, answer in at most five short bullet lines. Plain words. No headings, no code blocks, no file-by-file list.',
  'Say what was added, what was removed or changed in behaviour, and anything that looks unfinished (a stub, a TODO, code nothing calls), risky, or unrelated to this feature. If nothing looks off, say so in one line.',
  'Say only what the changes show. Where you are shown a whole file and not a diff, say what the file does, and do not guess what it replaced.',
].join('\n')

// The question, with the feature's name in front of the changes themselves.
export const explainPrompt = (block: Block, changes: string): string =>
  [`Feature: ${block.name}${block.summary ? ` (${block.summary})` : ''}`, '', changes].join('\n')

// ---- Checklist -------------------------------------------------------------

export const CHECKS_MAX = 8
// A check counts only while the code it was made on still stands.
export const checksTally = (checks: Check[]) => ({
  total: checks.length,
  passed: checks.filter(c => c.state === 'passed' && !c.stale).length,
  failed: checks.filter(c => c.state === 'failed' && !c.stale).length,
})
export const checkWord = (c: Check) =>
  c.stale || !c.state ? 'not checked' : c.state === 'passed' ? 'passed' : 'failed'

// What Claude is asked when someone presses "Have Claude write the checklist".
export function checklistBrief(idx: Index, id: string): string {
  const block = idx.byId.get(id)
  const parts = idx
    .subtree(id)
    .map(x => idx.byId.get(x))
    .filter((b): b is Block => b !== undefined && b.files.length > 0)

  return [
    `Write the checklist for the feature "${block?.name ?? id}" (\`${id}\`) on the CodeBlocks map.`,
    '',
    'A checklist is 3 to 5 checks that must all hold for the feature to count as working. Each is one short sentence in plain words, about what the feature does for the person using it, and something a test or a command can show. Not how the code is built.',
    '',
    parts.length > 1 ? 'Write one checklist for each of these parts:' : 'The feature:',
    ...parts.flatMap(p => [`- ${p.name} (\`${p.id}\`)`, ...p.files.slice(0, 20).map(f => `    ${f}`)]),
    '',
    'Read the files first. Then save each checklist with the tool `mcp__codeblocks-pane__update_blocks` (if it is not loaded, load it with ToolSearch, query `select:mcp__codeblocks-pane__update_blocks`): `{ "block": "<part id>", "checks": ["...", "..."] }`.',
    'Do not change any code, and do not mark anything as tested: a test does that.',
  ].join('\n')
}

// ---- Ripple ----------------------------------------------------------------

// The blocks that rely on any of `ids` directly: a change there may reach
// them. An edge runs from the block that imports to the block it imports.
export function dependentsOf(map: FeatureMap, ids: string[]): string[] {
  const changed = new Set(ids)

  return [...new Set(map.edges.filter(e => changed.has(e.to) && !changed.has(e.from)).map(e => e.from))]
}

// Where a feature sits in the pane. What is broken needs fixing whatever else
// is true of it; after that, what was added or edited since someone last
// looked comes before the rest, and what works comes last.
export type PaneGroup = 'fresh' | Status
export const PANE_GROUPS: PaneGroup[] = ['fresh', 'broken', 'untested', 'working']
export const paneGroup = (status: Status, isFresh: boolean): PaneGroup =>
  status === 'broken' ? 'broken' : isFresh ? 'fresh' : status

// Lines added and removed between two versions of a file, as a diff counts
// them. `before` is null for a file that did not exist.
const LCS_MAX_CELLS = 1_000_000
const linesOf = (text: string): string[] => {
  if (text === '') return []
  const lines = text.split('\n')
  if (lines[lines.length - 1] === '') lines.pop()

  return lines
}
// The longest run of lines two lists share, in order.
function sharedInOrder(a: string[], b: string[]): number {
  let prev = new Array<number>(b.length + 1).fill(0)
  for (const line of a) {
    const row = new Array<number>(b.length + 1).fill(0)
    for (let j = 0; j < b.length; j++) {
      row[j + 1] = line === b[j] ? (prev[j] ?? 0) + 1 : Math.max(prev[j + 1] ?? 0, row[j] ?? 0)
    }
    prev = row
  }

  return prev[b.length] ?? 0
}
// For a rewrite too large to line up: the lines both hold, in any order.
function sharedAnyOrder(a: string[], b: string[]): number {
  const left = new Map<string, number>()
  for (const line of a) left.set(line, (left.get(line) ?? 0) + 1)
  let shared = 0
  for (const line of b) {
    const n = left.get(line) ?? 0
    if (n > 0) {
      left.set(line, n - 1)
      shared++
    }
  }

  return shared
}
export function lineDelta(before: string | null, after: string): LineCount {
  const a = before === null ? [] : linesOf(before)
  const b = linesOf(after)
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  const x = a.slice(start, endA)
  const y = b.slice(start, endB)
  const shared = x.length * y.length <= LCS_MAX_CELLS ? sharedInOrder(x, y) : sharedAnyOrder(x, y)

  return { added: y.length - shared, removed: x.length - shared }
}

// `git diff --numstat` as counts by file. A binary file has no line count
// and is left out; anything that is not a numstat line is ignored.
export function parseNumstat(text: string): Map<string, LineCount> {
  const counts = new Map<string, LineCount>()
  for (const line of text.split('\n')) {
    const m = /^(\d+)\t(\d+)\t(.+)$/.exec(line)
    if (m) counts.set(m[3] as string, { added: Number(m[1]), removed: Number(m[2]) })
  }

  return counts
}

export const sumLines = (counts: LineCount[]): LineCount =>
  counts.reduce((sum, c) => ({ added: sum.added + c.added, removed: sum.removed + c.removed }), { added: 0, removed: 0 })

// "+12 −3 lines": said with a sign and a word, so it reads without colour.
export function linesShown(count: LineCount): string {
  const parts = [count.added > 0 ? `+${count.added}` : '', count.removed > 0 ? `−${count.removed}` : ''].filter(Boolean)
  if (parts.length === 0) return ''
  const isOne = count.added + count.removed === 1

  return `${parts.join(' ')} ${isOne ? 'line' : 'lines'}`
}

// A command as one short line for the pane: the part that says what runs.
// A leading "cd <folder> &&" and the project's own path say nothing a person
// needs, and they push the real command off the end of the line.
export const COMMAND_SHOWN = 40
const LEADING_CD = /^cd\s+(?:"[^"]*"|'[^']*'|(?:\\.|[^\s;&|])+)\s*(?:&&|;)\s*/
export function commandShown(command: string, root: string, max = COMMAND_SHOWN): string {
  let text = command.replace(/\s+/g, ' ').trim()
  while (LEADING_CD.test(text)) text = text.replace(LEADING_CD, '')
  if (root !== '') text = text.split(`${root}/`).join('').split(root).join('.')

  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

export const faultPlace = (fault: Pick<Fault, 'file' | 'line'>) =>
  fault.line !== undefined ? `${fault.file}:${fault.line}` : fault.file

// What Claude is asked when someone presses "Have Claude fix it".
export function fixBrief(items: { block: Block; fault: Fault }[]): string {
  const one = items.length === 1
  const head = one
    ? `Fix the error CodeBlocks caught in the feature "${items[0]?.block.name}" (\`${items[0]?.block.id}\`).`
    : `Fix the errors CodeBlocks caught in these features: ${items.map(i => `"${i.block.name}" (\`${i.block.id}\`)`).join(', ')}.`
  const body = items.map(({ block, fault }) =>
    [
      `${block.name}, at ${faultPlace(fault)}:`,
      '```',
      fault.excerpt || fault.text,
      '```',
      fault.command ? `It came from: \`${fault.command}\`` : 'It was in a message from the user.',
    ].join('\n'),
  )
  const commands = [...new Set(items.map(i => i.fault.command).filter(Boolean))]
  const tail =
    commands.length > 0
      ? `Find the cause, fix it, then run ${commands.map(c => `\`${c}\``).join(' and ')} again: the feature leaves Broken when that passes. Then record what you verified with the update_blocks tool.`
      : 'Find the cause, fix it, check that it is gone, and record the result with the update_blocks tool.'

  return [head, '', ...body, '', tail].join('\n')
}
