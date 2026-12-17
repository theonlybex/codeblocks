// Turns a scan into a feature map: the model names the blocks and says which
// folders and files each owns; the rest is worked out here, so every file ends
// in exactly one block and every connection comes from a real import.
import type { EngineInterface } from 'claude-code'

import type { Block, Edge, FeatureMap } from '../types'
import { digest, dirname, scanProject } from './scan'
import type { Scan } from './scan'

// What the model answers: a block, with the folders and files it owns.
export type Draft = {
  id: string
  name: string
  parent: string
  summary: string
  dirs: string[]
  files: string[]
  entrypoints: string[]
}

const STRINGS = { type: 'array', items: { type: 'string' } }
const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['blocks'],
  properties: {
    blocks: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'name', 'parent', 'summary', 'dirs', 'files', 'entrypoints'],
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          parent: { type: 'string' },
          summary: { type: 'string' },
          dirs: STRINGS,
          files: STRINGS,
          entrypoints: STRINGS,
        },
      },
    },
  },
}

const RULES = `You map a codebase into feature blocks for a visual feature map.

You get a digest of the project: every source file by directory, with its exports, routes and which directories it imports from.

Answer with JSON only: {"blocks": [{"id", "name", "parent", "summary", "dirs", "files", "entrypoints"}]}

Rules:
- 4 to 12 top-level blocks ("parent": ""), each a user-facing feature or a clear system capability. A tiny project may have fewer.
- Give a top-level block 2 to 8 sub-blocks when it covers more than about 6 files. A sub-block's "parent" is its parent's id.
- "id" is lowercase and dot-separated along the hierarchy: "checkout", "checkout.payment".
- Group by feature, not by file type: a feature's component, API route and model belong together even in different folders.
- Shared infrastructure (database client, UI kit, config, utilities) goes in a "core" block with sub-blocks.
- "dirs" are directory paths the block owns whole (every file beneath, unless a deeper dir or a listed file says otherwise). "files" are single file paths. Use paths exactly as the digest spells them. Prefer "dirs" when a folder belongs to one block; list "files" when a folder is split between blocks.
- Every source file must land in exactly one block, the most specific one. A block with sub-blocks usually owns nothing itself.
- "summary" is one or two plain sentences: what the feature does and what it leans on.
- "entrypoints" are the routes or pages that start the feature, as the digest spells them; [] when none.`

export function parseDrafts(text: string): Draft[] {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('The model answered without a map.')
  const json = JSON.parse(text.slice(start, end + 1)) as { blocks?: unknown }
  if (!Array.isArray(json.blocks)) throw new Error('The model answered without blocks.')
  const strings = (v: unknown) =>
    Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : []

  return json.blocks
    .filter((b): b is Record<string, unknown> => typeof b === 'object' && b !== null)
    .map(b => ({
      id: typeof b.id === 'string' ? b.id : '',
      name: typeof b.name === 'string' ? b.name : '',
      parent: typeof b.parent === 'string' ? b.parent : '',
      summary: typeof b.summary === 'string' ? b.summary : '',
      dirs: strings(b.dirs),
      files: strings(b.files),
      entrypoints: strings(b.entrypoints),
    }))
}

const cleanId = (id: string) =>
  id.toLowerCase().replace(/[^a-z0-9.]+/g, '-').replace(/^[-.]+|[-.]+$/g, '')
const cleanDir = (dir: string) => dir.replace(/^\.?\/+/, '').replace(/\/+$/, '')

// Drafts plus the scan make the map. A file no draft claims goes to the block
// that owns most of its folder (walking up), else to an "Other" block.
export function assemble(project: string, scan: Scan, drafts: Draft[]): FeatureMap {
  const blocks: Block[] = []
  const dirsOf = new Map<string, string[]>()
  const wanted = new Map<string, string[]>()
  for (const d of drafts) {
    const id = cleanId(d.id) || cleanId(d.name)
    if (id === '' || blocks.some(b => b.id === id)) continue
    blocks.push({
      id,
      name: d.name.trim() || id,
      parent: cleanId(d.parent) || null,
      summary: d.summary.trim(),
      files: [],
      ...(d.entrypoints.length ? { entrypoints: d.entrypoints } : {}),
    })
    dirsOf.set(id, d.dirs.map(cleanDir))
    wanted.set(id, d.files.map(f => f.replace(/^\.\//, '')))
  }
  const ids = new Set(blocks.map(b => b.id))
  for (const b of blocks) {
    if (b.parent !== null && (!ids.has(b.parent) || b.parent === b.id)) b.parent = null
  }

  const known = new Set(scan.files.map(f => f.path))
  const owner = new Map<string, string>()
  for (const b of blocks) {
    for (const f of wanted.get(b.id) ?? []) {
      if (known.has(f) && !owner.has(f)) owner.set(f, b.id)
    }
  }
  // Longest owning folder wins; "" or "." owns the whole project.
  const claims: { dir: string; id: string }[] = []
  for (const b of blocks) {
    for (const dir of dirsOf.get(b.id) ?? []) {
      claims.push({ dir: dir === '.' ? '' : dir, id: b.id })
    }
  }
  claims.sort((a, b) => b.dir.length - a.dir.length)
  for (const f of scan.files) {
    if (owner.has(f.path)) continue
    const hit = claims.find(c => c.dir !== '' && f.path.startsWith(`${c.dir}/`))
    if (hit) owner.set(f.path, hit.id)
  }
  const unclaimed = scan.files.filter(f => !owner.has(f.path)).map(f => f.path)
  for (const path of unclaimed) {
    let dir = dirname(path)
    let found: string | undefined
    while (found === undefined) {
      const tally = new Map<string, number>()
      const prefix = dir === '.' ? '' : `${dir}/`
      for (const [file, id] of owner) {
        if (file.startsWith(prefix)) tally.set(id, (tally.get(id) ?? 0) + 1)
      }
      found = [...tally.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
      if (dir === '.') break
      dir = dirname(dir)
    }
    found ??= claims.find(c => c.dir === '')?.id
    if (found === undefined) {
      found = 'other'
      if (!ids.has(found)) {
        ids.add(found)
        blocks.push({
          id: found,
          name: 'Other',
          parent: null,
          summary: 'Files that did not fit a feature.',
          files: [],
        })
      }
    }
    owner.set(path, found)
  }
  const byId = new Map(blocks.map(b => [b.id, b]))
  for (const f of scan.files) byId.get(owner.get(f.path) as string)?.files.push(f.path)

  // Blocks left with no files and no children say nothing: drop them.
  let kept = blocks
  for (let pass = 0; pass < 4; pass++) {
    const before = kept.length
    kept = kept.filter(b => b.files.length > 0 || kept.some(k => k.parent === b.id))
    if (kept.length === before) break
  }

  const edges = new Map<string, Edge>()
  for (const f of scan.files) {
    const from = owner.get(f.path)
    if (!from) continue
    for (const imp of f.imports) {
      const to = owner.get(imp)
      if (!to || to === from) continue
      const key = `${from}|${to}`
      const e = edges.get(key) ?? { from, to, weight: 0, via: [] }
      e.weight += 1
      if ((e.via as { from: string; to: string }[]).length < 4) {
        e.via?.push({ from: f.path, to: imp })
      }
      edges.set(key, e)
    }
  }

  return {
    project,
    blocks: kept,
    edges: [...edges.values()],
    coverage: { total: scan.files.length, assigned: scan.files.length, unassigned: [] },
    autoPlaced: unclaimed,
    generatedAt: new Date().toISOString(),
  }
}

const titleOf = (dir: string) => {
  const words = dir.replace(/[-_.]+/g, ' ').trim()

  return words === '' ? dir : words[0]?.toUpperCase() + words.slice(1)
}

// Blocks straight from the folder tree, with no model: one block per top
// folder, and a sub-block per folder inside a large one.
export function draftsFromFolders(scan: Scan): Draft[] {
  const paths = scan.files.map(f => f.path)
  // Step past the folders every file shares (src/, packages/app/).
  let base = ''
  for (;;) {
    const heads = new Set(
      paths.map(p => {
        const rest = p.slice(base.length)
        const cut = rest.indexOf('/')

        return cut < 0 ? '' : rest.slice(0, cut)
      }),
    )
    const only = [...heads][0]
    if (heads.size !== 1 || only === undefined || only === '') break
    base += `${only}/`
  }
  const head = (path: string, from: string) => {
    const rest = path.slice(from.length)
    const cut = rest.indexOf('/')

    return cut < 0 ? '' : rest.slice(0, cut)
  }
  const routesIn = (prefix: string) =>
    scan.files.filter(f => f.path.startsWith(prefix)).flatMap(f => f.routes).slice(0, 6)

  const drafts: Draft[] = []
  const loose = paths.filter(p => head(p, base) === '')
  if (loose.length > 0) {
    drafts.push({
      id: 'root',
      name: 'Project root',
      parent: '',
      summary: `Files at the top of ${base === '' ? 'the project' : base}.`,
      dirs: [],
      files: loose,
      entrypoints: [],
    })
  }
  for (const top of [...new Set(paths.map(p => head(p, base)))].filter(Boolean).sort()) {
    const dir = `${base}${top}`
    const inside = paths.filter(p => p.startsWith(`${dir}/`))
    const id = cleanId(top) || 'block'
    drafts.push({
      id,
      name: titleOf(top),
      parent: '',
      summary: `Everything under ${dir}/ (${inside.length} files).`,
      dirs: [dir],
      files: [],
      entrypoints: routesIn(`${dir}/`),
    })
    const subs = [...new Set(inside.map(p => head(p, `${dir}/`)))].filter(Boolean).sort()
    if (inside.length <= 6 || subs.length < 2) continue
    for (const sub of subs) {
      drafts.push({
        id: `${id}.${cleanId(sub) || 'part'}`,
        name: titleOf(sub),
        parent: id,
        summary: `Everything under ${dir}/${sub}/.`,
        dirs: [`${dir}/${sub}`],
        files: [],
        entrypoints: routesIn(`${dir}/${sub}/`),
      })
    }
  }

  return drafts
}

const UNREACHABLE =
  'Claude could not be reached, so the map was not built. A saved map still opens offline. Try again when you are online, or map by folders.'

// Asking the model never falls back by itself: with no answer there is no map.
async function askModel($: EngineInterface, text: string): Promise<Draft[]> {
  const ask = (model: string) =>
    $.model.complete({
      model,
      system: RULES,
      prompt: `Project digest:\n\n${text}`,
      schema: SCHEMA,
      maxTokens: 20_000,
      timeoutMs: 120_000,
    })
  let answer = await ask('sonnet')
  if (!answer.isAnswered) {
    // No HTTP status at all means no network: a second try would only wait.
    const isOffline =
      answer.reason === 'aborted' || (answer.reason === 'api-error' && answer.status === null)
    if (isOffline) throw new Error(UNREACHABLE)
    answer = await ask(await $.session.model())
  }
  if (!answer.isAnswered) throw new Error(UNREACHABLE)

  return parseDrafts(answer.text)
}

// The whole pass, start to finish. `say` reports each stage to the pane.
export async function buildMap(
  $: EngineInterface,
  say: (phase: 'scanning' | 'grouping' | 'saving', note: string) => Promise<unknown>,
  options: { byFolders?: boolean } = {},
): Promise<FeatureMap> {
  const root = await $.session.root()
  const project = root.slice(root.lastIndexOf('/') + 1) || 'project'
  await say('scanning', 'Reading the project…')
  const scan = await scanProject($, root, (done, total) =>
    say('scanning', `Reading the project… ${done}/${total} files`),
  )
  if (scan.files.length === 0) {
    throw new Error('No source files found in this folder.')
  }
  const byFolders = options.byFolders === true
  await say(
    'grouping',
    byFolders
      ? `Grouping ${scan.files.length} files by folder…`
      : `Asking Claude to group ${scan.files.length} files into features…`,
  )
  const drafts = byFolders ? draftsFromFolders(scan) : await askModel($, digest(scan))
  const map: FeatureMap = {
    ...assemble(project, scan, drafts),
    groupedBy: byFolders ? 'folders' : 'model',
  }
  if (map.blocks.length === 0) throw new Error('No blocks could be made. Try again.')
  await say('saving', 'Saving the map…')

  return map
}
