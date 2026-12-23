// What agents leave behind: files nothing uses, lines that say the work is
// not finished, the same code written twice, and a feature that grew a lot in
// one go. Text in, plain data out; no model is asked.
import type { Block, Copy, LineCount, Stub } from '../types'
import { isTestFile } from './graph'
import type { Scanned } from './scan'
import { extname } from './scan'

// ---- Unfinished --------------------------------------------------------------

// A marker counts only where a person would have left it: in capitals, in a
// comment. A variable called `todo`, or the word in a string, is not one.
const COMMENT = String.raw`(?:\/\/|\/\*|^\s*\*|#|<!--|^\s*--)`
const MARKED = new RegExp(`${COMMENT}.*\\b(?:TODO|FIXME|XXX)\\b`)
// "Not implemented" said by the code itself: raised, thrown, or in a comment.
const UNBUILT = new RegExp(
  `(?:\\b(?:throw|raise|panic|abort|fatalError|Error|Exception)\\b|${COMMENT}).*\\bnot\\s+(?:yet\\s+)?implemented\\b`,
  'i',
)
const UNBUILT_NAMED = /\bNotImplemented(?:Error|Exception)\b|\b(?:todo|unimplemented)!\s*\(/
const isStub = (line: string) => MARKED.test(line) || UNBUILT.test(line) || UNBUILT_NAMED.test(line)
export const STUBS_PER_FILE = 5
const STUB_LINE_CHARS = 300
const STUB_SHOWN_CHARS = 120

// The lines of a file that say it is not finished.
export function stubsIn(file: string, src: string): Stub[] {
  const found: Stub[] = []
  const lines = src.split('\n')
  for (let i = 0; i < lines.length && found.length < STUBS_PER_FILE; i++) {
    const line = lines[i] as string
    if (line.length > STUB_LINE_CHARS || !isStub(line)) continue
    found.push({ file, line: i + 1, text: line.trim().replace(/\s+/g, ' ').slice(0, STUB_SHOWN_CHARS) })
  }

  return found
}

// ---- Unused ------------------------------------------------------------------

const JS_FAMILY = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.svelte', '.astro'])
const family = (file: string) => (JS_FAMILY.has(extname(file)) ? 'js' : extname(file))
// Files that are started, not imported: a program's entry, a framework's
// page or route, a config a tool reads, a script someone runs.
const STARTS_ALONE =
  /(^|\/)(index|main|app|server|cli|setup|manage|wsgi|asgi|conftest|__init__|__main__|layout|page|route|middleware|loading|error|not-found|template|\+page|\+layout|\+server|_app|_document|_layout|register|entry)(\.[a-z]+)*\.[a-z]+$/i
const CONFIG = /\.config\.[a-z]+$|(^|\/)[a-z]+rc\.[a-z]+$|(^|\/)(gulpfile|gruntfile|rakefile|fabfile|noxfile)\.[a-z]+$/i
const RUN_DIRS =
  /(^|\/)(scripts?|bin|tools|migrations?|seeds?|pages|routes|api|stories|examples?|e2e|public|functions|commands?|tasks|jobs|workers?|cron)\//i

// Files of the project that no other file imports. A language is judged only
// when the scan follows its imports at all (some file of it is imported by
// another); where it does not, every file would look unused.
export function unusedFiles(scan: Scanned[]): string[] {
  const used = new Set(scan.flatMap(f => f.imports))
  const followed = new Set([...used].map(family))

  return scan
    .filter(
      f =>
        !used.has(f.path) &&
        followed.has(family(f.path)) &&
        f.routes.length === 0 &&
        f.lines > 0 &&
        !isTestFile(f.path) &&
        !STARTS_ALONE.test(f.path) &&
        !CONFIG.test(f.path) &&
        !RUN_DIRS.test(f.path),
    )
    .map(f => f.path)
    .sort()
}

// ---- Copies ------------------------------------------------------------------

// A run this long of the same lines, in two files, is a copy.
const WINDOW = 6
export const COPY_MIN_LINES = 12
const COPIES_MAX = 60
const LINES_PER_FILE = 1500
// Lines so common that sharing them means nothing.
const NOISE = /^(?:import\b|from\b|export\s*\{|export\s+\*|use\s|using\s|package\s|#include|require\(|\/\/|#|\*|\/\*|[{}()\[\];,]+$|else\b|return;?$|break;?$|end$|pass$)/
// A run found in more files than this is boilerplate, not a copy.
const SHARED_BY_MAX = 4

const hash = (text: string): string => {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }

  return (h >>> 0).toString(36)
}

// Pairs of files that hold the same run of code, with about how many lines.
export function copiesIn(files: { path: string; src: string }[]): Copy[] {
  const seenIn = new Map<string, Set<number>>()
  files.forEach((file, at) => {
    if (isTestFile(file.path)) return
    const lines = file.src
      .split('\n')
      .map(l => l.trim().replace(/\s+/g, ' '))
      .filter(l => l.length >= 8 && !NOISE.test(l))
      .slice(0, LINES_PER_FILE)
      .map(hash)
    for (let i = 0; i + WINDOW <= lines.length; i++) {
      const key = lines.slice(i, i + WINDOW).join(' ')
      const where = seenIn.get(key)
      if (where) where.add(at)
      else seenIn.set(key, new Set([at]))
    }
  })
  const shared = new Map<string, number>()
  for (const where of seenIn.values()) {
    if (where.size < 2 || where.size > SHARED_BY_MAX) continue
    const list = [...where].sort((a, b) => a - b)
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const pair = `${list[i]} ${list[j]}`
        shared.set(pair, (shared.get(pair) ?? 0) + 1)
      }
    }
  }

  return [...shared]
    .map(([pair, windows]) => {
      const [a, b] = pair.split(' ').map(Number)

      return { file: files[a as number]?.path ?? '', other: files[b as number]?.path ?? '', lines: windows + WINDOW - 1 }
    })
    .filter(c => c.lines >= COPY_MIN_LINES)
    .sort((x, y) => y.lines - x.lines || x.file.localeCompare(y.file))
    .slice(0, COPIES_MAX)
}

// ---- Growth ------------------------------------------------------------------

// A feature that took on this many lines, and at least this share of what it
// was, grew a lot in one go.
export const GROWTH_MIN_LINES = 150
export const GROWTH_MIN_SHARE = 0.5

// How much a feature grew since someone last looked: `size` is its lines now,
// `lines` what was added and removed since. Null when it did not grow a lot,
// or when all of it is new.
export function growthOf(size: number, lines: LineCount): { net: number; percent: number } | null {
  const net = lines.added - lines.removed
  const before = size - net
  if (net < GROWTH_MIN_LINES || before <= 0 || net < before * GROWTH_MIN_SHARE) return null

  return { net, percent: Math.round((net / before) * 100) }
}

// ---- Putting it on the blocks ------------------------------------------------

const UNFINISHED_KEPT = 30
const COPIES_KEPT = 10

// Each block with what was found in its own files. A field with nothing in it
// is left off, so a clean block carries only its size.
export function withLeftovers(
  blocks: Block[],
  scan: Scanned[],
  sources: Map<string, string>,
): Block[] {
  const unused = new Set(unusedFiles(scan))
  const sizes = new Map(scan.map(f => [f.path, f.lines]))
  const copies = copiesIn([...sources].map(([path, src]) => ({ path, src })))

  return blocks.map(b => {
    const mine = new Set(b.files)
    const { unused: _unused, unfinished: _unfinished, copies: _copies, size: _size, ...rest } = b
    const gone = b.files.filter(f => unused.has(f))
    // A test quotes unfinished code on purpose: its files are not searched.
    const stubs = b.files
      .filter(f => !isTestFile(f))
      .flatMap(f => stubsIn(f, sources.get(f) ?? ''))
      .slice(0, UNFINISHED_KEPT)
    // A copy is told from the side of the block: its own file first.
    const twins = copies
      .filter(c => mine.has(c.file) || mine.has(c.other))
      .map(c => (mine.has(c.file) ? c : { file: c.other, other: c.file, lines: c.lines }))
      .slice(0, COPIES_KEPT)

    return {
      ...rest,
      size: b.files.reduce((sum, f) => sum + (sizes.get(f) ?? 0), 0),
      ...(gone.length > 0 ? { unused: gone } : {}),
      ...(stubs.length > 0 ? { unfinished: stubs } : {}),
      ...(twins.length > 0 ? { copies: twins } : {}),
    }
  })
}

// What Claude is asked when someone presses "Have Claude clean up".
export function cleanupBrief(name: string, id: string, blocks: Block[]): string {
  const unused = blocks.flatMap(b => b.unused ?? [])
  const stubs = blocks.flatMap(b => b.unfinished ?? [])
  const copies = blocks.flatMap(b => b.copies ?? [])

  return [
    `Clean up the leftovers CodeBlocks found in the feature "${name}" (\`${id}\`). Work only on what is listed here.`,
    ...(unused.length
      ? [
          '',
          'No file of the project imports these. Before removing one, make sure nothing starts or loads it another way: a framework convention, a config, a script, a dynamic import, a string that names it. Remove what is truly unused; leave the rest and say why.',
          ...unused.map(f => `- ${f}`),
        ]
      : []),
    ...(stubs.length
      ? [
          '',
          'These lines say the work is not finished. For each: finish it if what is missing is clear from the code around it; otherwise leave it and tell me what it still needs.',
          ...stubs.map(s => `- ${s.file}:${s.line}  ${s.text}`),
        ]
      : []),
    ...(copies.length
      ? [
          '',
          'The same code is in both files of each pair. Where it is one piece of behaviour, keep it in one place and use it from both; where the two only look alike, leave them.',
          ...copies.map(c => `- ${c.file} and ${c.other} (about ${c.lines} lines)`),
        ]
      : []),
    '',
    'Then run the tests that cover what you touched, and record the result with `mcp__codeblocks-pane__update_blocks`. End with a short list: what you removed, what you finished, what you left and why.',
  ].join('\n')
}
