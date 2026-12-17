import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Block, FeatureMap, Job, LogEntry, Nav, Status } from '../types'
import {
  STATUS_COLOR,
  STATUS_WORD,
  computeLevel,
  connectionsOf,
  contextPack,
  indexMap,
  outsideFocus,
} from './graph'
import type { MapNode } from './graph'
import { buildMap } from './mapping'

const PANE = 'codeblocks'
const TITLE = 'CodeBlocks'
const COMMAND = 'codeblocks'
const MAP_FILE = '.codeblocks/map.json'
const LOG_FILE = '.codeblocks/log.json'
const FOCUS_FILE = '.codeblocks/focus.json'
const FILE_CAP = 24
const LOG_SHOWN = 10
const LOG_KEPT = 200
const WATCH_MS = 4000
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const STATUSES: Status[] = ['working', 'untested', 'broken']
const GROUP_TITLE: Record<Status, string> = {
  working: 'Working',
  untested: 'Needs testing',
  broken: 'Broken',
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

type Log = Record<string, LogEntry[]>

const IDLE: Job = { phase: 'idle', note: '' }
const HOME: Nav = { view: null, selected: null }
const NO_LOG: Log = {}

// Change a tag when the value's fields change: it declines what an earlier
// version stored, which outlives a reload.
const mapAtom = atom(
  { plugin: 'codeblocks-pane', key: 'map' } as const,
  null as FeatureMap | null,
  { shape: 'map-2' },
)
const navAtom = atom({ plugin: 'codeblocks-pane', key: 'nav' } as const, HOME, {
  shape: 'nav-1',
})
const jobAtom = atom({ plugin: 'codeblocks-pane', key: 'job' } as const, IDLE, {
  shape: 'job-1',
})
const logAtom = atom({ plugin: 'codeblocks-pane', key: 'log' } as const, NO_LOG, {
  shape: 'log-1',
})
const taskAtom = atom({ plugin: 'codeblocks-pane', key: 'task' } as const, '')
const focusAtom = atom(
  { plugin: 'codeblocks-pane', key: 'focus' } as const,
  null as string | null,
)

const isBusy = (job: Job) => job.phase !== 'idle' && job.phase !== 'error'
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
const isStatus = (v: unknown): v is Status =>
  v === 'working' || v === 'untested' || v === 'broken'
const two = (n: number) => String(n).padStart(2, '0')

function when(at: string): string {
  const d = new Date(at)
  if (Number.isNaN(d.getTime())) return ''

  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${two(d.getHours())}:${two(d.getMinutes())}`
}

// The saved map, or null when the project has none (or it does not parse).
async function loadMap($: EngineInterface): Promise<FeatureMap | null> {
  try {
    const root = await $.session.root()
    const path = `${root}/${MAP_FILE}`
    if (!(await $.fs.exists(path))) return null
    const json = JSON.parse(await $.fs.read(path)) as Partial<FeatureMap>
    if (!Array.isArray(json.blocks) || json.blocks.length === 0) return null
    const blocks: Block[] = json.blocks
      .filter(b => typeof b?.id === 'string' && typeof b?.name === 'string')
      .map(b => ({
        ...b,
        parent: b.parent ?? null,
        files: b.files ?? [],
        status: isStatus(b.status) ? b.status : undefined,
      }))

    return {
      project: json.project ?? root.slice(root.lastIndexOf('/') + 1),
      blocks,
      edges: Array.isArray(json.edges) ? json.edges : [],
      coverage: json.coverage,
      autoPlaced: json.autoPlaced,
      generatedAt: json.generatedAt,
      groupedBy: json.groupedBy === 'folders' ? 'folders' : json.groupedBy === 'model' ? 'model' : undefined,
    }
  } catch {
    return null
  }
}

async function loadLog($: EngineInterface): Promise<Log> {
  try {
    const path = `${await $.session.root()}/${LOG_FILE}`
    if (!(await $.fs.exists(path))) return {}
    const json = JSON.parse(await $.fs.read(path)) as unknown
    if (typeof json !== 'object' || json === null || Array.isArray(json)) return {}
    const out: Log = {}
    for (const [id, list] of Object.entries(json as Record<string, unknown>)) {
      if (!Array.isArray(list)) continue
      out[id] = list.filter(
        (x): x is LogEntry =>
          typeof x === 'object' && x !== null && typeof (x as LogEntry).text === 'string',
      )
    }

    return out
  } catch {
    return {}
  }
}

async function save($: EngineInterface, file: string, value: unknown): Promise<void> {
  const root = await $.session.root()
  await $.fs.write(`${root}/${file}`, JSON.stringify(value, null, 2) + '\n')
}

// Adds a line to a block's history. A repeat of the last edit (same file,
// same request) counts up instead of adding a line.
async function addLog($: EngineInterface, blockId: string, entry: LogEntry): Promise<void> {
  await update($, logAtom, log => {
    const list = [...(log[blockId] ?? [])]
    const last = list[list.length - 1]
    if (
      last && entry.kind === 'edit' && last.kind === 'edit' &&
      last.file === entry.file && last.task === entry.task
    ) {
      list[list.length - 1] = { ...last, at: entry.at, count: (last.count ?? 1) + 1 }
    } else list.push(entry)

    return { ...log, [blockId]: list.slice(-LOG_KEPT) }
  })
  await save($, LOG_FILE, await read($, logAtom))
}

// Sets the status of a block and everything inside it, and logs it.
async function setStatus(
  $: EngineInterface,
  blockId: string,
  status: Status,
  by: LogEntry['by'],
  note?: string,
): Promise<boolean> {
  const map = await read($, mapAtom)
  if (!map) return false
  const inside = new Set(indexMap(map).subtree(blockId))
  if (inside.size === 0) return false
  await update($, mapAtom, cur =>
    cur && {
      ...cur,
      blocks: cur.blocks.map(b =>
        inside.has(b.id) ? { ...b, status, statusNote: note } : b,
      ),
    },
  )
  const saved = await read($, mapAtom)
  if (saved) await save($, MAP_FILE, saved)
  await addLog($, blockId, {
    at: new Date().toISOString(),
    kind: 'status',
    by,
    text: `Marked ${STATUS_WORD[status]}${note ? `: ${note}` : ''}`,
  })

  return true
}

// An edit Claude just made: find the block that owns the file and log it.
async function noteEdit($: EngineInterface, path: string): Promise<void> {
  const map = await read($, mapAtom)
  if (!map) return
  const root = await $.session.root()
  const file = path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path
  if (file.startsWith('/') || file.startsWith('.codeblocks/')) return
  let owner = map.blocks.find(b => b.files.includes(file))?.id
  // A new file belongs with the block that owns most of its folder.
  let dir = file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : ''
  while (owner === undefined && dir !== '') {
    const count = new Map<string, number>()
    for (const b of map.blocks) {
      const n = b.files.filter(f => f.startsWith(`${dir}/`)).length
      if (n > 0) count.set(b.id, n)
    }
    owner = [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
    dir = dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : ''
  }
  if (owner === undefined) return
  const task = await read($, taskAtom)
  await addLog($, owner, {
    at: new Date().toISOString(),
    kind: 'edit',
    by: 'claude',
    file,
    text: `Edited ${file}`,
    ...(task ? { task } : {}),
  })
}

// The block saved as Claude's focus, if the file names one.
async function loadFocus($: EngineInterface): Promise<string | null> {
  try {
    const path = `${await $.session.root()}/${FOCUS_FILE}`
    if (!(await $.fs.exists(path))) return null
    const json = JSON.parse(await $.fs.read(path)) as { blockId?: unknown }

    return typeof json.blockId === 'string' ? json.blockId : null
  } catch {
    return null
  }
}

// Keeps Claude inside one block (or lets it go, with null), and logs it.
async function setFocus($: EngineInterface, blockId: string | null): Promise<void> {
  const before = await read($, focusAtom)
  if (before === blockId) return
  await update($, focusAtom, () => blockId)
  const path = `${await $.session.root()}/${FOCUS_FILE}`
  if (blockId === null) {
    if (await $.fs.exists(path)) await $.fs.remove(path)
  } else {
    await save($, FOCUS_FILE, { blockId, setAt: new Date().toISOString() })
  }
  const at = new Date().toISOString()
  if (before !== null) {
    await addLog($, before, { at, kind: 'note', by: 'you', text: 'Released Claude from this feature' })
  }
  if (blockId !== null) {
    await addLog($, blockId, { at, kind: 'note', by: 'you', text: 'Focused Claude on this feature' })
  }
}

// One pass over the project: scan, group, save, show. Started unawaited from
// a press or a command, so it outlives the hook that began it.
async function runMapping($: EngineInterface, byFolders = false): Promise<void> {
  if (isBusy(await read($, jobAtom))) return
  await update($, jobAtom, () => ({
    phase: 'scanning' as const,
    note: 'Reading the project…',
  }))
  try {
    const fresh = await buildMap(
      $,
      (phase, note) => update($, jobAtom, () => ({ phase, note })),
      { byFolders },
    )
    // What was already known about a block's health survives a re-map.
    const before = new Map((await read($, mapAtom))?.blocks.map(b => [b.id, b]))
    const map: FeatureMap = {
      ...fresh,
      blocks: fresh.blocks.map(b => {
        const old = before.get(b.id)

        return old?.status ? { ...b, status: old.status, statusNote: old.statusNote } : b
      }),
    }
    await save($, MAP_FILE, map)
    await update($, mapAtom, () => map)
    await update($, navAtom, () => HOME)
    await update($, jobAtom, () => IDLE)
    $.ui.toast(`Feature map ready: ${plural(map.blocks.length, 'block')}`)
  } catch (err) {
    const note = err instanceof Error ? err.message : 'Mapping failed.'
    await update($, jobAtom, () => ({ phase: 'error' as const, note }))
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: COMMAND,
      description: 'Show the feature map of this project in a pane',
    })
    await $.tool.register({
      name: 'update_blocks',
      description:
        "Record the state of feature blocks on the user's CodeBlocks map, the pane beside the chat. " +
        'Call it when you finish or test work on a feature. Set status "working" only after you ran the ' +
        'feature or its tests and they passed, "broken" when it fails, "untested" when it is built but ' +
        'not verified. Always give a one-line note saying what you did or how you tested it: the note ' +
        "goes in that feature's log. Block ids and names are in .codeblocks/map.json.",
      inputSchema: {
        type: 'object',
        required: ['updates'],
        properties: {
          updates: {
            type: 'array',
            items: {
              type: 'object',
              required: ['block', 'note'],
              properties: {
                block: { type: 'string', description: 'Block id (e.g. "auth.login") or name' },
                status: { type: 'string', enum: STATUSES },
                note: { type: 'string', description: 'What was done or how it was tested' },
              },
            },
          },
        },
      },
      isDeferred: false,
    })
    // A reload ends any run in flight; do not leave its spinner behind.
    await update($, jobAtom, () => IDLE)
    const map = await loadMap($)
    await update($, mapAtom, () => map)
    await update($, logAtom, await loadLog($).then(log => () => log))
    const focused = await loadFocus($)
    await update($, focusAtom, () => focused)
    if (map) void $.ui.open({ id: PANE, title: TITLE })

    // Keep the pane in step with the files: Claude, or you, may edit them.
    let seen = ''
    await $.clock.every(WATCH_MS, async () => {
      try {
        const path = `${await $.session.root()}/${MAP_FILE}`
        if (!(await $.fs.exists(path))) return
        const stat = await $.fs.stat(path)
        const mark = `${stat.mtimeMs}:${stat.size}`
        const isFirst = seen === ''
        if (mark === seen) return
        seen = mark
        if (isFirst) return
        const onDisk = await loadMap($)
        if (onDisk) await update($, mapAtom, () => onDisk)
        const logOnDisk = await loadLog($)
        await update($, logAtom, () => logOnDisk)
      } catch {
        // A file caught mid-write is read again on the next tick.
      }
    })

    return next(e)
  })

  on('command.run', { command: COMMAND }, async ($, e) => {
    const saved = await loadMap($)
    if (saved) await update($, mapAtom, () => saved)
    await $.ui.open({ id: PANE, title: TITLE })
    const focusArg = /^focus\b\s*(.*)$/i.exec(e.args.trim())
    if (focusArg) {
      const want = (focusArg[1] ?? '').trim()
      const map = saved ?? (await read($, mapAtom))
      if (!map) return { text: 'No feature map yet. Run /codeblocks map first.', isTextDisplayOnly: true }
      if (want === '' || /^(off|clear|none)$/i.test(want)) {
        await setFocus($, null)

        return { text: 'Focus cleared. Claude can work anywhere in the project.', isTextDisplayOnly: true }
      }
      const q = want.toLowerCase()
      const block =
        map.blocks.find(b => b.id === want) ??
        map.blocks.find(b => b.name.toLowerCase() === q) ??
        map.blocks.find(b => b.id.includes(q) || b.name.toLowerCase().includes(q))
      if (!block) return { text: `No feature matches "${want}".`, isTextDisplayOnly: true }
      await setFocus($, block.id)

      return {
        text: `Claude is focused on ${block.name}. It starts from that feature's files and asks before editing others.`,
        isTextDisplayOnly: true,
      }
    }
    const args = e.args.trim().toLowerCase().split(/\s+/)
    const byFolders = args.includes('folders') || args.includes('offline')
    const wantsNew = byFolders || /^(map|remap|re-map)$/.test(args[0] ?? '')
    if (wantsNew) void runMapping($, byFolders)

    return {
      text: wantsNew
        ? 'Mapping the project. The feature map appears in the CodeBlocks pane.'
        : saved
          ? 'Feature map opened in the CodeBlocks pane.'
          : 'CodeBlocks pane opened. Press "Map this project" to build the feature map.',
      isTextDisplayOnly: true,
    }
  })

  // The request Claude is working on, so an edit's log line can say why.
  on('prompt.submit', async ($, e, next) => {
    const text = e.text.trim()
    if (text !== '' && !text.startsWith('/') && e.isMeta !== true) {
      await update($, taskAtom, () => text.replace(/\s+/g, ' ').slice(0, 140))
    }
    // While a block is focused, Claude reads its context pack beside the prompt.
    const focus = await read($, focusAtom)
    const map = focus !== null && e.command === undefined ? await read($, mapAtom) : null
    const pack = map && focus !== null ? contextPack(map, indexMap(map), focus) : null

    return next(pack ? { ...e, context: [...(e.context ?? []), pack] } : e)
  })

  // While a block is focused, an edit to an unrelated block's file is put to
  // the person. This only ever tightens: a deny from anyone else stands.
  on('tool.check', async ($, e, next) => {
    const verdict = await next(e)
    if (!EDIT_TOOLS.has(e.tool) || verdict.decision === 'deny') return verdict
    const focus = await read($, focusAtom)
    const map = focus !== null ? await read($, mapAtom) : null
    const args = (e.input ?? {}) as Record<string, unknown>
    const path = args.file_path ?? args.notebook_path
    if (!map || focus === null || typeof path !== 'string') return verdict
    const root = await $.session.root()
    const file = path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path
    if (file.startsWith('/') || file.startsWith('.codeblocks/')) return verdict
    const idx = indexMap(map)
    const whose = outsideFocus(map, idx, focus, file)
    if (whose === null) return verdict

    return {
      decision: 'ask' as const,
      reason: `CodeBlocks: ${file} belongs to ${whose}, outside the focused feature "${idx.byId.get(focus)?.name ?? focus}".`,
    }
  }).catch(($, e, next) => next(e))

  // Every edit Claude makes lands in the log of the block that owns the file.
  on('tool.call', async ($, e, next) => {
    const ran = await next(e)
    if (EDIT_TOOLS.has(e.tool) && ran.deny === undefined && ran.isError !== true) {
      const args = e as unknown as Record<string, unknown>
      const path = args.file_path ?? args.notebook_path
      if (typeof path === 'string') void noteEdit($, path).catch(() => undefined)
    }

    return ran
  })

  on('tool.run', { tool: 'mcp__codeblocks-pane__update_blocks' }, async ($, e) => {
    const map = await read($, mapAtom)
    if (!map) return { result: 'No CodeBlocks map for this project yet. Ask the user to run /codeblocks map.' }
    const updates = (e as unknown as { updates?: unknown }).updates
    if (!Array.isArray(updates)) return { result: 'Give "updates": a list of { block, status?, note }.' }
    const lines: string[] = []
    for (const raw of updates as Record<string, unknown>[]) {
      const want = typeof raw.block === 'string' ? raw.block.trim() : ''
      const note = typeof raw.note === 'string' ? raw.note.trim().slice(0, 300) : ''
      const q = want.toLowerCase()
      const block =
        map.blocks.find(b => b.id === want) ??
        map.blocks.find(b => b.name.toLowerCase() === q) ??
        map.blocks.find(b => q !== '' && (b.id.includes(q) || b.name.toLowerCase().includes(q)))
      if (!block) {
        lines.push(`No block matches "${want}".`)
        continue
      }
      if (isStatus(raw.status)) {
        await setStatus($, block.id, raw.status, 'claude', note || undefined)
        lines.push(`${block.name}: marked ${STATUS_WORD[raw.status]}.`)
      } else if (note !== '') {
        await addLog($, block.id, { at: new Date().toISOString(), kind: 'note', by: 'claude', text: note })
        lines.push(`${block.name}: note logged.`)
      }
    }

    return { result: lines.join('\n') || 'Nothing to update.' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Progress } = $.ui.resolve(e)
    const map = await read($, mapAtom)
    const nav = await read($, navAtom)
    const job = await read($, jobAtom)
    const log = await read($, logAtom)
    const savedFocus = await read($, focusAtom)

    const status = isBusy(job) ? (
      <Progress label={job.note} />
    ) : job.phase === 'error' ? (
      <Text color="error">{job.note}</Text>
    ) : null

    if (!map) {
      return (
        <Box flexDirection="column" gap="md" padding="md">
          <Text size="heading" weight="semibold">No feature map yet</Text>
          <Text dimColor>
            CodeBlocks reads the project once (imports, routes, exports), asks
            Claude to group the files into features, and saves the result to{' '}
            {MAP_FILE}. After that the map opens offline.
          </Text>
          {status}
          {!isBusy(job) && (
            <Box flexDirection="column" gap="sm">
              <Box flexDirection="row" flexWrap="wrap" gap="sm">
                <Button key="map" variant="primary" onPress={() => void runMapping($)}>
                  {job.phase === 'error' ? 'Try again with Claude' : 'Map this project'}
                </Button>
                <Button key="map-folders" onPress={() => void runMapping($, true)}>
                  Map by folders
                </Button>
              </Box>
              <Text dimColor size="caption">
                Map by folders needs no connection: each top folder becomes a
                feature and its sub-folders become the parts.
              </Text>
            </Box>
          )}
        </Box>
      )
    }

    const idx = indexMap(map)
    const view = nav.view !== null && idx.byId.has(nav.view) ? nav.view : null
    const level = computeLevel(map, idx, view)
    const features = level.nodes.filter(n => n.depth === 1)
    const picked = level.nodes.find(n => n.id === nav.selected)
    const selected = picked?.id ?? null
    // A focus on a block the map no longer has is no focus.
    const focus = savedFocus !== null && idx.byId.has(savedFocus) ? savedFocus : null
    const focusPath = focus !== null ? idx.ancestors(focus) : []

    // Connections in plain words: what each block relies on, and what a
    // change to it affects. Both come from real imports.
    const ties = new Map(level.nodes.map(n => [n.id, connectionsOf(map, idx, n.id)]))
    const reliesOn = (id: string) => (ties.get(id) ?? []).filter(c => c.dir !== 'used-by')
    const affects = (id: string) => (ties.get(id) ?? []).filter(c => c.dir !== 'uses')
    const pickedRelies = new Set(picked ? reliesOn(picked.id).map(c => c.id) : [])
    const pickedAffects = new Set(picked ? affects(picked.id).map(c => c.id) : [])

    const go = (to: Nav) => update($, navAtom, () => to)
    // Show a block wherever it lives: on a level that has it as a button.
    const reveal = (id: string) => {
      const path = idx.ancestors(id)

      return go({ view: path.length >= 3 ? (path[path.length - 3] as string) : null, selected: id })
    }

    const totalFiles =
      map.coverage?.total ?? map.blocks.reduce((sum, b) => sum + b.files.length, 0)
    const crumbs = [
      { id: null as string | null, name: 'All features' },
      ...(view ? idx.ancestors(view) : []).map(id => ({
        id: id as string | null,
        name: idx.byId.get(id)?.name ?? id,
      })),
    ]

    // One block as a button: a roomy card with its status on the border.
    const card = (node: MapNode) => {
      const isPicked = node.id === selected

      return (
        <Button
          key={`block:${node.id}`}
          label={`${node.block.name}, ${STATUS_WORD[node.status]}`}
          plain
          onPress={() => go({ view, selected: isPicked ? null : node.id })}
        >
          <Box
            flexDirection="column"
            borderStyle={isPicked ? 'bold' : 'round'}
            borderColor={STATUS_COLOR[node.status]}
            paddingX="lg"
            paddingY="sm"
            minWidth={node.depth === 1 ? 28 : 18}
          >
            <Text weight="semibold" size={node.depth === 1 ? 'heading' : 'body'}>
              {isPicked ? '▸ ' : ''}
              {node.block.name}
            </Text>
            <Text size="caption">
              <Text color={STATUS_COLOR[node.status]}>●</Text> {STATUS_WORD[node.status]}
              <Text dimColor> · {plural(node.files, 'file')}</Text>
            </Text>
            {reliesOn(node.id).length + affects(node.id).length > 0 ? (
              <Text dimColor size="caption">
                relies on {reliesOn(node.id).length} · affects {affects(node.id).length}
              </Text>
            ) : null}
            {picked && (pickedRelies.has(node.id) || pickedAffects.has(node.id)) ? (
              <Text size="caption" color="suggestion">
                {pickedRelies.has(node.id) && pickedAffects.has(node.id)
                  ? `tied to ${picked.block.name} both ways`
                  : pickedRelies.has(node.id)
                    ? `${picked.block.name} relies on this`
                    : `affected by ${picked.block.name}`}
              </Text>
            ) : null}
            {focusPath.includes(node.id) ? (
              <Text size="caption" weight="semibold">
                ◎ {node.id === focus ? 'Claude is focused here' : 'Claude is focused inside'}
              </Text>
            ) : null}
          </Box>
        </Button>
      )
    }

    let details = null
    if (picked) {
      const block = picked.block
      const files = idx.filesOf(block.id)
      const entry = idx
        .subtree(block.id)
        .flatMap(id => idx.byId.get(id)?.entrypoints ?? [])
      const history = idx
        .subtree(block.id)
        .flatMap(id => log[id] ?? [])
        .sort((a, b) => (a.at < b.at ? 1 : -1))
      details = (
        <Box flexDirection="column" gap="md" paddingLeft="md" paddingY="sm">
          <Box flexDirection="column">
            <Text size="heading" weight="semibold">{block.name}</Text>
            <Text dimColor mono size="caption">{block.id}</Text>
          </Box>
          {block.summary ? <Text>{block.summary}</Text> : null}
          <Box flexDirection="column" gap="sm">
            <Box flexDirection="row" flexWrap="wrap" gap="sm" alignItems="center">
              <Text dimColor size="caption">Relies on</Text>
              {reliesOn(block.id).length === 0 && <Text size="caption">nothing else</Text>}
              {reliesOn(block.id).map(tie => (
                <Button key={`relies:${tie.id}`} onPress={() => reveal(tie.id)}>
                  {idx.byId.get(tie.id)?.name ?? tie.id}
                </Button>
              ))}
            </Box>
            <Box flexDirection="row" flexWrap="wrap" gap="sm" alignItems="center">
              <Text dimColor size="caption">Changing it affects</Text>
              {affects(block.id).length === 0 && <Text size="caption">nothing else</Text>}
              {affects(block.id).map(tie => (
                <Button key={`affects:${tie.id}`} onPress={() => reveal(tie.id)}>
                  {idx.byId.get(tie.id)?.name ?? tie.id}
                </Button>
              ))}
            </Box>
          </Box>
          <Box flexDirection="column" gap="sm">
            <Box flexDirection="row">
              {block.id === focus ? (
                <Button key="unfocus" onPress={() => setFocus($, null)}>Release Claude</Button>
              ) : (
                <Button key="focus" variant="primary" onPress={() => setFocus($, block.id)}>
                  Focus Claude here
                </Button>
              )}
            </Box>
            <Text dimColor size="caption">
              {block.id === focus
                ? 'Claude starts from this feature and asks before editing unrelated ones.'
                : 'Claude will start from this feature and ask before editing unrelated ones.'}
            </Text>
          </Box>
          <Box flexDirection="column" gap="sm">
            <Text>
              <Text color={STATUS_COLOR[picked.status]}>●</Text> {STATUS_WORD[picked.status]}
              {block.statusNote ? <Text dimColor> · {block.statusNote}</Text> : null}
            </Text>
            <Box flexDirection="row" flexWrap="wrap" gap="sm" alignItems="center">
              <Text dimColor size="caption">Mark as</Text>
              {STATUSES.map(s => (
                <Button
                  key={`status:${s}`}
                  onPress={() => setStatus($, block.id, s, 'you').then(() => undefined)}
                >
                  {s === 'working' ? 'Working' : s === 'untested' ? 'Needs testing' : 'Broken'}
                </Button>
              ))}
            </Box>
          </Box>
          <Box flexDirection="column">
            <Text dimColor size="caption" weight="semibold">LOG</Text>
            {history.length === 0 && (
              <Text dimColor size="footnote">
                Nothing recorded yet. Edits Claude makes to this feature and
                every status change show up here.
              </Text>
            )}
            {history.slice(0, LOG_SHOWN).map(item => (
              <Box flexDirection="column">
                <Text size="footnote">
                  <Text dimColor>{when(item.at)}</Text>{' '}
                  {item.kind === 'edit' ? '' : `${item.by === 'you' ? 'You' : 'Claude'}: `}
                  {item.text}
                  {item.count && item.count > 1 ? ` ×${item.count}` : ''}
                </Text>
                {item.task ? (
                  <Text dimColor size="caption" maxLines={1}>for: {item.task}</Text>
                ) : null}
              </Box>
            ))}
            {history.length > LOG_SHOWN && (
              <Text dimColor size="caption">
                and {history.length - LOG_SHOWN} earlier in {LOG_FILE}
              </Text>
            )}
          </Box>
          {picked.depth === 2 && picked.kids > 0 && (
            <Box flexDirection="row">
              <Button key="open" onPress={() => go({ view: block.id, selected: null })}>
                Open the {plural(picked.kids, 'part')} of {block.name}
              </Button>
            </Box>
          )}
          {entry.length > 0 && (
            <Box flexDirection="column">
              <Text dimColor size="caption" weight="semibold">ENTRYPOINTS</Text>
              {entry.map(text => (
                <Text mono size="footnote">{text}</Text>
              ))}
            </Box>
          )}
          <Box flexDirection="column">
            <Text dimColor size="caption" weight="semibold">FILES</Text>
            {files.slice(0, FILE_CAP).map(file => (
              <Text mono size="footnote" wrap="truncate-start">{file}</Text>
            ))}
            {files.length > FILE_CAP && (
              <Text dimColor size="caption">
                and {files.length - FILE_CAP} more in {MAP_FILE}
              </Text>
            )}
          </Box>
        </Box>
      )
    }

    return (
      <Box flexDirection="column" gap="md" padding="md">
        <Box flexDirection="row" justifyContent="space-between" alignItems="center">
          <Box flexDirection="column">
            <Text weight="semibold">{map.project}</Text>
            <Text dimColor size="caption">
              {plural(totalFiles, 'file')} · {plural(map.blocks.length, 'block')} ·{' '}
              {plural(map.edges.length, 'connection')}
            </Text>
          </Box>
          {!isBusy(job) && (
            <Button key="remap" onPress={() => void runMapping($)}>Re-map</Button>
          )}
        </Box>
        {status}
        {!isBusy(job) && job.phase === 'error' && (
          <Box flexDirection="row">
            <Button key="map-folders" onPress={() => void runMapping($, true)}>
              Map by folders instead
            </Button>
          </Box>
        )}
        {focus !== null && (
          <Box flexDirection="row" alignItems="center" gap="sm">
            <Text>
              ◎ Claude is focused on{' '}
              <Text weight="semibold">{idx.byId.get(focus)?.name ?? focus}</Text>
            </Text>
            <Button key="focus-off" plain onPress={() => setFocus($, null)}>Release</Button>
          </Box>
        )}
        {map.groupedBy === 'folders' && (
          <Text dimColor size="caption">
            Grouped by folders, without Claude. Press Re-map for features
            named by what the code does.
          </Text>
        )}
        <Box flexDirection="row" flexWrap="wrap" alignItems="center">
          {crumbs.map((crumb, i) => {
            const isHere = i === crumbs.length - 1

            return isHere ? (
              <Text weight="semibold">{crumb.name}</Text>
            ) : (
              <Box flexDirection="row" alignItems="center">
                <Button
                  key={`crumb:${crumb.id ?? 'root'}`}
                  plain
                  onPress={() => go({ view: crumb.id, selected: null })}
                >
                  {crumb.name}
                </Button>
                <Text dimColor> › </Text>
              </Box>
            )
          })}
        </Box>
        {!picked && (
          <Text dimColor size="caption">
            Press a feature to see its log, its files, what it relies on and what it affects.
          </Text>
        )}
        {STATUSES.map(group => {
          const inGroup = features.filter(f => f.status === group)

          return (
            <Box flexDirection="column" gap="md">
              <Text weight="semibold">
                <Text color={STATUS_COLOR[group]}>●</Text> {GROUP_TITLE[group]}{' '}
                <Text dimColor>· {plural(inGroup.length, 'feature')}</Text>
              </Text>
              {inGroup.length === 0 && (
                <Text dimColor size="caption">Nothing here.</Text>
              )}
              {inGroup.map(feature => {
                const parts = level.nodes.filter(n => n.parent === feature.id)
                const isOpen =
                  picked !== undefined &&
                  (picked.id === feature.id || picked.parent === feature.id)

                return (
                  <Box flexDirection="column" gap="sm">
                    {card(feature)}
                    {parts.length > 0 && (
                      <Box flexDirection="row" flexWrap="wrap" gap="sm" paddingLeft="lg">
                        {parts.map(card)}
                      </Box>
                    )}
                    {isOpen ? details : null}
                  </Box>
                )
              })}
            </Box>
          )
        })}
      </Box>
    )
  })
}
