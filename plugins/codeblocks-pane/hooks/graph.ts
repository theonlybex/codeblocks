// Pure functions over a feature map: index it, work out each block's status,
// and pick what one level of the map shows.
import type { Block, Fault, FeatureMap, Flag, LineCount, LogEntry, Status } from '../types'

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

// The moving parts of a block the map already knows: who imports it, and
// what it imports. An edge runs from the block that imports to the one imported.
const CORNERS_MAX = 12
export function cornersOf(map: FeatureMap, idx: Index, id: string): string[] {
  const inside = new Set(idx.subtree(id))
  const name = (x: string) => idx.byId.get(x)?.name ?? x
  const rows: string[] = []
  for (const e of map.edges) {
    const isIn = inside.has(e.to) && !inside.has(e.from)
    const isOut = inside.has(e.from) && !inside.has(e.to)
    if (!isIn && !isOut) continue
    const via = (e.via ?? []).slice(0, 2).map(v => `${v.from} imports ${v.to}`).join('; ')
    rows.push(
      isIn
        ? `way in: ${name(e.from)} uses it${via ? ` (${via})` : ''}`
        : `way out: it uses ${name(e.to)}${via ? ` (${via})` : ''}`,
    )
  }

  return rows.slice(0, CORNERS_MAX)
}

// The brief a test agent gets for one block: place a flag at each moving part,
// and record them. The plugin runs them from then on. `guide` is the
// project's own testing note, if any.
export function testBrief(map: FeatureMap, idx: Index, id: string, guide: string): string | null {
  const block = idx.byId.get(id)
  if (!block) return null
  const path = idx.ancestors(id).map(x => idx.byId.get(x)?.name ?? x).join(' → ')
  const parts = idx
    .subtree(id)
    .map(x => idx.byId.get(x))
    .filter((b): b is Block => b !== undefined && b.files.length > 0)
  const entry = idx.subtree(id).flatMap(x => idx.byId.get(x)?.entrypoints ?? [])
  const corners = cornersOf(map, idx, id)
  const lines = [
    `Place checkflags on one feature of this project and record them. The feature is "${path}" (\`${id}\`).`,
    block.summary ?? '',
    '',
    'A checkflag is a unit test placed at one moving part of the feature. It knows what the feature is expected to do there, and compares that with what happened. Once placed, CodeBlocks runs the flags by itself after every change to the feature, with no agent. You place them once, so place them well.',
    '',
    'The parts (record flags for each id):',
    ...parts.flatMap(p => [
      `- ${p.name} (\`${p.id}\`)`,
      ...p.files.slice(0, 40).map(f => `    ${f}`),
      ...(p.flags?.length
        ? [
            '    Flags it already has (keep the ones that still fit, add what is missing):',
            ...p.flags.map(f => `      - ${f.name}${isProven(f) ? ` [${f.file ?? ''}: ${f.test}]` : ' [words only, no test yet]'}`),
          ]
        : []),
    ]),
    ...(entry.length ? ['', `Entrypoints: ${entry.join(', ')}`] : []),
    ...(corners.length ? ['', 'Moving parts the map already knows, from the imports:', ...corners.map(c => `- ${c}`)] : []),
    ...(guide.trim() ? ['', 'How this project is tested (from .codeblocks/notes/testing.md):', guide.trim().slice(0, 3000)] : []),
    '',
    'How to work:',
    '1. Open the files above with the Read tool: the notes kept for this feature arrive with the first file, and may already say how it is tested. Read these files and the project\'s test setup, not the rest of the project.',
    '2. List the moving parts of each part: every way in (a function, route, command or handler that other code or a person calls), every way out (a call into another feature, the disk, the network, the clock), and each distinct thing it does, including what it does with bad or missing input. Not one happy path: every way it can be used.',
    `3. Place one flag at each: a unit test in the project's own test files, in the framework the project already uses. If the project has no tests yet, use the test runner built into its language and add no dependency. Give each test a name no other test has: the name is how its result is found in the output. A test the project already has that does this job is a flag already: record it, do not write it twice. ${FLAGS_MIN} to ${FLAGS_MAX} flags a part.`,
    '4. Simulate what is outside the feature: fake the network, the disk, the clock and other services, so the flags run in seconds, offline, and cost nothing to run again.',
    '5. Run them once, to see that they run.',
    '6. Record with the tool `mcp__codeblocks-pane__update_blocks` (if it is not loaded, load it first with ToolSearch, query `select:mcp__codeblocks-pane__update_blocks`): one update per part id, with `flags`: a list of `{ "name": a few words naming the moving part, "checks": what it checks, in one plain sentence, "expects": the expected behaviour, in one plain sentence, "file": the test file, "test": the name of the test exactly as the runner prints it }`; `command`: one shell command, run from the project root, that runs this part\'s flags, prints the name of every test that fails, and exits 0 only when all pass; and a one-line `note`. Leave `status` out: CodeBlocks runs the command itself and colours the feature from what each flag reports. The answer of the tool says what each flag reported.',
    '',
    'Rules:',
    '- You may add and edit test files only. Do not change the feature\'s code, and do not fix what a flag catches: a failing flag is the finding.',
    '- Never bend a flag to make it pass. It says what the feature should do, not what it happens to do.',
    '- If a part cannot be unit tested at all, record no flags for it, and a note that begins "Could not flag:" and says why.',
    '- Other agents may be testing other features at the same time: run tests scoped to this feature, and do not stop or restart processes you did not start.',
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

// ---- Checkflags ------------------------------------------------------------

export const FLAGS_MIN = 3
export const FLAGS_MAX = 12
// A flag is proven when it names the test that carries it.
export const isProven = (f: Flag): f is Flag & { test: string } => (f.test ?? '').trim() !== ''
// Only proven flags count, and a result counts only while the code it was run
// on still stands.
export const flagsTally = (flags: Flag[]) => {
  const proven = flags.filter(isProven)

  return {
    total: proven.length,
    passed: proven.filter(f => f.state === 'passed' && !f.stale).length,
    failed: proven.filter(f => f.state === 'failed' && !f.stale).length,
    unproven: flags.length - proven.length,
  }
}
// Green is this and nothing else: it has flags, and every one of them passed.
export const allFlagsPass = (flags: Flag[]) => {
  const t = flagsTally(flags)

  return t.total > 0 && t.passed === t.total
}
export type FlagWord = 'passed' | 'failed' | 'not run' | 'not proven'
export const flagWord = (f: Flag): FlagWord =>
  !isProven(f) ? 'not proven' : f.stale || !f.state ? 'not run' : f.state
// A mark beside the word, so the state reads without colour.
export const FLAG_MARK: Record<FlagWord, string> = { passed: '✓', failed: '✕', 'not run': '○', 'not proven': '?' }

const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g
const RUN_FAILED = /✗|✕|✖|✘|×|\bnot ok\b|\bFAIL(?:ED|URE|S)?\b|\bfail(?:ed|ure|s)?\b|\bERROR\b/
const RUN_PASSED = /✓|✔|√|\bPASS(?:ED|ES)?\b|\bpass(?:ed|es)?\b|\bok\b/
// A line that says what happened where something else was expected.
const GOT_LINE = /AssertionError|assert(?:ion)? failed|\bExpected\b|\bexpected\b|\bReceived\b|\breceived\b|\bActual\b|\bactual\b|\bto (?:be|equal|contain|match|throw|have)\b|!==?|\bnot equal\b|\bError:/
const GOT_VALUE = /^(?:[-+]\s*)?(?:Expected|Received|Actual|Got|Want)\b\s*:?/i
const GOT_START = /^(?:\w*Error|assert(?:ion)? failed)\b\s*:?/i
// A line where the runner starts on another test.
const NEXT_TEST = /^(?:\((?:pass|fail|skip)\)|✓|✔|√|✗|✕|✖|✘|×|ok\b|not ok\b|PASS\b|FAIL\b)/
const RUN_LINES = 6000
const GOT_REACH = 14
const GOT_CHARS = 240

export type FlagResult = { state?: 'passed' | 'failed'; got?: string }

// What each flag reported in the output of the command that ran them. A flag
// is found by the name of its test: on a line that says it failed, it failed
// (and the lines after it say what happened instead); on a line that says it
// passed, it passed. A run that exited clean without naming any flag passed
// them all; one that named some says nothing of a flag it did not name.
export function readFlagRun(output: string, exitCode: number, flags: Flag[]): FlagResult[] {
  const lines = output.split('\n').slice(-RUN_LINES).map(l => l.replace(ANSI, ''))
  const isClean = exitCode === 0 && !STILL_FAILING.test(output)
  // What happened instead, from the lines under the one that named the test,
  // up to where the next test begins. The values come first ("Expected: 0",
  // "Received: 5"), then a line that begins with the error, then any line
  // that mentions one.
  const gotNear = (at: number, name: string): string | undefined => {
    const own = (lines[at] ?? '').split(name).slice(1).join(' ').replace(/^[\s:–—-]+/, '').trim()
    if (GOT_LINE.test(own)) return own
    const under = lines.slice(at + 1, at + 1 + GOT_REACH).map(l => l.trim())
    const next = under.findIndex(l => NEXT_TEST.test(l))
    const near = next >= 0 ? under.slice(0, next) : under
    const values = near.filter(l => GOT_VALUE.test(l)).slice(0, 2)
    if (values.length > 0) return values.join(' · ')

    return near.find(l => GOT_START.test(l)) ?? near.find(l => GOT_LINE.test(l))
  }
  const found = flags.map((flag): FlagResult & { isSeen: boolean } => {
    if (!isProven(flag)) return { isSeen: false }
    const name = flag.test.trim()
    let hasPassed = false
    let hasFailed = false
    let got: string | undefined
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] ?? ''
      if (!line.includes(name)) continue
      // The name itself may hold "fails" or "ok": the rest of the line says how it went.
      const rest = line.split(name).join(' ')
      if (RUN_FAILED.test(rest)) hasFailed = true
      else if (RUN_PASSED.test(rest)) hasPassed = true
      // Once it is known to have failed, any later mention may carry the reason.
      if (hasFailed) got = got ?? gotNear(i, name)
    }
    if (hasFailed) {
      return { isSeen: true, state: 'failed', ...(got ? { got: got.replace(/\s+/g, ' ').slice(0, GOT_CHARS) } : {}) }
    }

    return hasPassed ? { isSeen: true, state: 'passed' } : { isSeen: false }
  })
  const isQuiet = !found.some(f => f.isSeen)

  return found.map((f, i): FlagResult => {
    if (f.state) return { state: f.state, ...(f.got ? { got: f.got } : {}) }

    return isClean && isQuiet && isProven(flags[i] as Flag) ? { state: 'passed' } : {}
  })
}

// ---- The wave --------------------------------------------------------------

// The wave shows as snow falling behind the pane: one drawing of small white
// pixels, each falling at its own speed and swaying a little, the near ones
// larger, brighter and faster than the far ones. The drawing animates itself,
// so the pane is not drawn again to move it. It is much taller than a pane and
// is cut off at the pane's edge; every flake starts part of the way down, so
// the snow is already falling everywhere when it appears.
export const SNOW_WIDTH = 800
export const SNOW_HEIGHT = 6000
const SNOW_FLAKES = 170
export function snowSvg(flakes = SNOW_FLAKES): string {
  // The same snow every time: a small generator with a fixed start.
  let seed = 20261224
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296

    return seed / 4294967296
  }
  const one = (n: number) => Math.round(n * 10) / 10
  const drawn = Array.from({ length: flakes }, () => {
    // How near it is: 0 far, 1 near.
    const near = rand()
    const size = one(3 + near * 6)
    const fall = one(95 - near * 55 + rand() * 10)
    const sway = one(4 + rand() * 5)

    return (
      `<g class="f" style="animation-duration:${fall}s;animation-delay:-${one(rand() * fall)}s;opacity:${one(0.35 + near * 0.6)}">` +
      `<rect class="s" x="${Math.round(rand() * (SNOW_WIDTH - 12))}" y="0" width="${size}" height="${size}" style="animation-duration:${sway}s;animation-delay:-${one(rand() * sway)}s"/></g>`
    )
  })

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${SNOW_WIDTH}" height="${SNOW_HEIGHT}" viewBox="0 0 ${SNOW_WIDTH} ${SNOW_HEIGHT}">`,
    '<style>',
    `@keyframes fall{from{transform:translateY(-20px)}to{transform:translateY(${SNOW_HEIGHT + 20}px)}}`,
    '@keyframes sway{from{transform:translateX(-14px)}to{transform:translateX(14px)}}',
    '.f{animation-name:fall;animation-timing-function:linear;animation-iteration-count:infinite;fill:#ffffff}',
    '.s{animation-name:sway;animation-timing-function:ease-in-out;animation-iteration-count:infinite;animation-direction:alternate}',
    // On a light screen white snow would not show.
    '@media (prefers-color-scheme: light){.f{fill:#8a8f98}}',
    '</style>',
    ...drawn,
    '</svg>',
  ].join('')
}

// The features of the whole project in the order the pane lists them, each
// with its group: what is new or changed, then broken, then needing a test,
// then working.
export function paneLayout(map: FeatureMap, idx: Index): { id: string; group: PaneGroup }[] {
  const features = computeLevel(map, idx, null).nodes.filter(n => n.depth === 1)
  const isFresh = (id: string) =>
    idx.subtree(id).some(x => {
      const b = idx.byId.get(x)

      return b?.isNew === true || (b?.changed?.length ?? 0) > 0
    })
  const placed = features.map(f => ({ id: f.id, group: paneGroup(f.status, isFresh(f.id)) }))

  return PANE_GROUPS.flatMap(group => placed.filter(f => f.group === group))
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

// What Claude is asked to fix in one block: a caught error, flags that
// failed, or both.
export type FixItem = { block: Block; fault?: Fault; flags?: Flag[]; command?: string }

// What Claude is asked when someone presses "Have Claude fix it".
export function fixBrief(items: FixItem[], attempt?: { n: number; of: number }): string {
  const one = items.length === 1
  const named = one
    ? `the feature "${items[0]?.block.name}" (\`${items[0]?.block.id}\`)`
    : `these features: ${items.map(i => `"${i.block.name}" (\`${i.block.id}\`)`).join(', ')}`
  const hasFlags = items.some(i => (i.flags?.length ?? 0) > 0)
  const faults = items.filter(i => i.fault)
  const head = hasFlags
    ? `Fix the flags CodeBlocks found failing in ${named}.`
    : `Fix the error${faults.length > 1 ? 's' : ''} CodeBlocks caught in ${named}.`
  const body = items.flatMap(({ block, fault, flags, command }) => [
    ...(fault
      ? [
          [
            `${block.name}, at ${faultPlace(fault)}:`,
            '```',
            fault.excerpt || fault.text,
            '```',
            fault.command ? `It came from: \`${fault.command}\`` : 'It was in a message from the user.',
          ].join('\n'),
        ]
      : []),
    ...(flags?.length
      ? [
          [
            `${block.name}: ${flags.length === 1 ? 'this flag' : `these ${flags.length} flags`} failed.`,
            ...flags.flatMap(f => [
              `- ${f.name}${f.file ? ` (${f.file}: "${f.test ?? ''}")` : ''}`,
              `  Checks: ${f.checks}`,
              `  Expects: ${f.expects}`,
              `  Got: ${f.got ?? 'not captured: run the command below to see it'}`,
            ]),
            ...(command ? [`Run them with: \`${command}\``] : []),
          ].join('\n'),
        ]
      : []),
  ])
  const commands = [...new Set(faults.map(i => i.fault?.command).filter(Boolean))]
  const tail = hasFlags
    ? `Find the cause in the feature's code and fix it there. Do not change a flag to make it pass; if a flag itself is wrong, say so and why before you touch it. CodeBlocks runs the flags again by itself when you finish${attempt ? `, and asks again while any still fails, up to ${attempt.of} tries` : ''}.`
    : commands.length > 0
      ? `Find the cause, fix it, then run ${commands.map(c => `\`${c}\``).join(' and ')} again: the feature leaves Broken when that passes. Then record what you verified with the update_blocks tool.`
      : 'Find the cause, fix it, check that it is gone, and record the result with the update_blocks tool.'

  return [
    head,
    ...(attempt && attempt.n > 1 ? [`This is try ${attempt.n} of ${attempt.of}: the last fix did not make it pass.`] : []),
    '',
    ...body,
    '',
    tail,
  ].join('\n')
}
