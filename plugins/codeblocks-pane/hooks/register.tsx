import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Activity, Block, Fault, FeatureMap, Job, LogEntry, Nav, Release, Status, TestRun, Tests } from '../types'
import {
  FAULTS_PER_OUTPUT,
  LOOKS_ONLY,
  STATUS_COLOR,
  STATUS_WORD,
  STILL_FAILING,
  computeLevel,
  arrivalNote,
  connectionsOf,
  commandShown,
  contextPack,
  faultPlace,
  featureIndex,
  findFaults,
  fixBrief,
  indexMap,
  noteFile,
  outsideFocus,
  statusOf,
  testBrief,
} from './graph'
import type { MapNode } from './graph'
import { buildMap } from './mapping'
import { listSourceFiles } from './scan'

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
// Opening a file of a feature is arriving there, whether to read or to edit.
const ARRIVAL_TOOLS = new Set(['Read', ...EDIT_TOOLS])
const NOTES_SHOWN = 2400
const MAIN_LOOP = 'main'
const TESTING_GUIDE = '.codeblocks/notes/testing.md'
// A loop that has gone quiet this long is no longer shown as working.
const ACTIVITY_STALE_MS = 3 * 60 * 1000
// A test agent that never reported is given up on after this long.
const TEST_STALE_MS = 30 * 60 * 1000
const NEXT_TEST_MS = 250
// "Test all" starts this many at once and keeps the rest in line.
const MAX_FROM_LINE = 4
// The file list is compared with the map at most this often.
const SYNC_EVERY_MS = 15 * 1000
// GitHub is asked for a newer version at most this often.
const RELEASE_CHECK_MS = 7 * 24 * 60 * 60 * 1000
const CHANGED_KEPT = 60
// A feature's button is CARD_MIN cells wide at least, CARD_TEXT of them
// inside its padding. The error on it wraps in that width, so a long error
// makes the button taller and never wider: the slot beside it keeps its place.
const CARD_MIN = 28
const PART_MIN = 18
const CARD_TEXT = 24
// Letters of a caught error on a button (two rows of CARD_TEXT with its
// "Error · " label), and of the place under it (one row, in mono).
const FAULT_ON_CARD = 40
const PLACE_ON_CARD = 24
// The slot beside a button, when it holds text: wide enough to read, narrow
// enough to sit to the right of the button in a pane of ordinary width. Its
// text wraps inside it, to LIVE_LINES rows at most.
const LIVE_WIDTH = 22
const LIVE_LINES = 2
// Letters of a file's path in that slot: the end of it, which names the file.
const FILE_IN_SLOT = 30
const FAULTS_SHOWN = 3
const EXCERPT_SHOWN = 10
const UPDATE_COMMAND =
  'claude plugin marketplace update codeblocks && claude plugin update codeblocks-pane@codeblocks'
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
const NO_NOTES: Record<string, string> = {}
const notesAtom = atom({ plugin: 'codeblocks-pane', key: 'notes' } as const, NO_NOTES, {
  shape: 'notes-1',
})
const NONE_SEEN: string[] = []
const seenAtom = atom({ plugin: 'codeblocks-pane', key: 'seen' } as const, NONE_SEEN)
// Loops that have been given the feature index this session.
const briefedAtom = atom({ plugin: 'codeblocks-pane', key: 'briefed' } as const, NONE_SEEN)
const NO_ACTIVITY: Record<string, Activity> = {}
const activityAtom = atom(
  { plugin: 'codeblocks-pane', key: 'activity' } as const,
  NO_ACTIVITY,
  { shape: 'activity-1' },
)
const NO_TESTS: Tests = { queue: [], running: [], isPaused: false, stopped: [] }
const testsAtom = atom({ plugin: 'codeblocks-pane', key: 'tests' } as const, NO_TESTS, {
  shape: 'tests-3',
})
// The test an agent is running, if it is one of ours.
const runOf = (tests: Tests, who: unknown): TestRun | undefined =>
  tests.running.find(r => r.agentId !== '' && r.agentId === who)
const releaseAtom = atom({ plugin: 'codeblocks-pane', key: 'release' } as const, null as Release)

const isBusy = (job: Job) => job.phase !== 'idle' && job.phase !== 'error'
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
const isStatus = (v: unknown): v is Status =>
  v === 'working' || v === 'untested' || v === 'broken'
const two = (n: number) => String(n).padStart(2, '0')
const cut = (text: string, n: number) => (text.length > n ? `${text.slice(0, n - 1)}…` : text)
const cutStart = (text: string, n: number) => (text.length > n ? `…${text.slice(1 - n)}` : text)
// A command as it is compared from one run to the next: spacing, "2>&1" and
// a closing "| tail" do not make it another command.
const sameCommand = (command: string) =>
  command
    .replace(/\s+/g, ' ')
    .replace(/\s*2>&1/g, '')
    .replace(/\s*\|\s*(?:tail|head)\b[^|]*$/, '')
    .trim()
    .slice(0, 300)
// The prompt behind "Have Claude fix it" quotes the error: it is not a new one.
const FIX_PROMPT = /^Fix the errors? CodeBlocks caught/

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

async function saveText($: EngineInterface, file: string, text: string): Promise<void> {
  const root = await $.session.root()
  await $.fs.write(`${root}/${file}`, text)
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
      blocks: cur.blocks.map(b => {
        if (!inside.has(b.id)) return b
        // A verdict from a person or a test replaces a caught error.
        const { error: _error, ...rest } = b

        return { ...rest, status, statusNote: note }
      }),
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

// Reads output for errors that point at files of the project. The feature
// that owns the file goes to Broken, with the error on it. A feature whose
// error came from this same command and is no longer in its output goes back
// to needing a test. Returns what Claude should know, a line each.
async function catchFaults(
  $: EngineInterface,
  output: string,
  source: { from: 'you' } | { from: 'command'; command: string; hasFailed: boolean },
): Promise<string[]> {
  const map = await read($, mapAtom)
  if (!map) return []
  // A command that exited fine, or a message, has to look like an error report.
  const kind = source.from === 'you' ? 'typed' : source.hasFailed ? 'failed' : 'quiet'
  const found = findFaults(output, map.blocks.flatMap(b => b.files), await $.session.root(), kind)
  const at = new Date().toISOString()
  const named = new Map<string, Fault>()
  for (const f of found) {
    const owner = map.blocks.find(b => b.files.includes(f.file))
    if (!owner || named.has(owner.id)) continue
    named.set(owner.id, {
      ...f,
      from: source.from,
      ...(source.from === 'command' ? { command: source.command } : {}),
      at,
    })
  }
  // The same error seen again is not news.
  const caught = new Map(
    [...named].filter(([id, f]) => {
      const old = map.blocks.find(b => b.id === id)?.error

      return !(old && old.text === f.text && old.file === f.file)
    }),
  )
  const hasPassed =
    source.from === 'command' &&
    (source.hasFailed
      ? found.length > 0 && found.length < FAULTS_PER_OUTPUT
      : !STILL_FAILING.test(output))
  const cleared =
    source.from === 'command' && hasPassed
      ? map.blocks.filter(
          b => b.error?.from === 'command' && b.error.command === source.command && !named.has(b.id),
        )
      : []
  if (caught.size === 0 && cleared.length === 0) return []
  const clearedIds = new Set(cleared.map(b => b.id))
  await update($, mapAtom, cur =>
    cur && {
      ...cur,
      blocks: cur.blocks.map(b => {
        const fault = caught.get(b.id)
        if (fault) {
          return { ...b, status: 'broken' as const, statusNote: cut(fault.text, 140), error: fault }
        }
        if (!clearedIds.has(b.id)) return b
        const { error: _error, ...rest } = b

        return { ...rest, status: 'untested' as const, statusNote: 'the command that failed no longer fails here' }
      }),
    },
  )
  const saved = await read($, mapAtom)
  if (saved) await save($, MAP_FILE, saved)
  const said: string[] = []
  for (const [id, fault] of caught) {
    const name = map.blocks.find(b => b.id === id)?.name ?? id
    await addLog($, id, {
      at,
      kind: 'error',
      by: source.from === 'you' ? 'you' : 'claude',
      text: `${fault.text} (${faultPlace(fault)})`,
      file: fault.file,
    })
    said.push(
      source.from === 'command'
        ? `CodeBlocks marked the feature "${name}" broken: ${fault.text} (${faultPlace(fault)}). When it is fixed, run the same command again: the mark clears when it no longer fails there.`
        : `CodeBlocks: the error in this message points at the feature "${name}" (${faultPlace(fault)}), now marked broken. When it is fixed and checked, record that with the update_blocks tool.`,
    )
  }
  for (const b of cleared) {
    await addLog($, b.id, {
      at,
      kind: 'status',
      by: 'claude',
      text: `No longer fails in \`${source.from === 'command' ? cut(source.command, 80) : ''}\`: back to ${STATUS_WORD.untested}`,
    })
    said.push(`CodeBlocks: the feature "${b.name}" no longer fails here and is back to "${STATUS_WORD.untested}".`)
  }
  if (caught.size > 0) {
    const names = [...caught.keys()].map(id => map.blocks.find(b => b.id === id)?.name ?? id)
    $.ui.toast(`CodeBlocks caught an error in ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}`)
  }

  return said
}

// The block a project file belongs to. A file the map does not list (a new
// one) belongs with the block that owns most of its folder.
function ownerOf(map: FeatureMap, file: string): string | undefined {
  let owner = map.blocks.find(b => b.files.includes(file))?.id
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

  return owner
}

// A path as the map spells it: relative to the project, or null outside it.
async function projectFile($: EngineInterface, path: string): Promise<string | null> {
  const root = await $.session.root()
  const file = path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path

  return file.startsWith('/') ? null : file
}

// Every block's notes file that exists, by block id.
async function loadNotes($: EngineInterface, map: FeatureMap | null): Promise<Record<string, string>> {
  if (!map) return {}
  const root = await $.session.root()
  const found = await Promise.all(
    map.blocks.map(async b => {
      try {
        const path = `${root}/${noteFile(b.id)}`

        return (await $.fs.exists(path)) ? ([b.id, await $.fs.read(path)] as const) : null
      } catch {
        return null
      }
    }),
  )

  return Object.fromEntries(found.filter((x): x is readonly [string, string] => x !== null))
}

// One block's notes, read again: you or Claude may have edited the file.
async function refreshNote($: EngineInterface, blockId: string): Promise<void> {
  try {
    const path = `${await $.session.root()}/${noteFile(blockId)}`
    const text = (await $.fs.exists(path)) ? await $.fs.read(path) : ''
    await update($, notesAtom, notes => {
      if ((notes[blockId] ?? '') === text) return notes
      const { [blockId]: _dropped, ...rest } = notes

      return text === '' ? rest : { ...rest, [blockId]: text }
    })
  } catch {
    // Unreadable now: the pane keeps what it had.
  }
}

// Something worth knowing next time, added to the block's notes file.
async function learn($: EngineInterface, block: Block, text: string): Promise<void> {
  await refreshNote($, block.id)
  const before = ((await read($, notesAtom))[block.id] ?? '').trimEnd()
  const day = new Date().toISOString().slice(0, 10)
  const head = before === '' ? `# ${block.name}\n` : before
  const next = `${head}\n- ${day}: ${text.replace(/\s+/g, ' ').trim()}\n`
  await saveText($, noteFile(block.id), next)
  await update($, notesAtom, notes => ({ ...notes, [block.id]: next }))
  await addLog($, block.id, {
    at: new Date().toISOString(),
    kind: 'note',
    by: 'claude',
    text: `Added to the notes: ${text.replace(/\s+/g, ' ').trim().slice(0, 200)}`,
  })
}

// Claude just opened a project file. The first time it reaches a feature in
// a request, it is handed that feature's notes (its parent's first).
// `who` is the loop that opened it: the main conversation and each subagent
// arrive separately, since none of them has read what another was handed.
async function arrive($: EngineInterface, path: string, who: string): Promise<string | null> {
  const map = await read($, mapAtom)
  const file = map ? await projectFile($, path) : null
  if (!map || file === null) return null
  if (file.startsWith('.codeblocks/')) {
    // Claude read or wrote a notes file itself: keep the pane in step.
    const block = map.blocks.find(b => noteFile(b.id) === file)
    if (block) await refreshNote($, block.id)

    return null
  }
  const owner = ownerOf(map, file)
  if (owner === undefined) return null
  const idx = indexMap(map)
  const seen = await read($, seenAtom)
  const fresh = idx.ancestors(owner).filter(id => !seen.includes(`${who}|${id}`))
  if (fresh.length === 0) return null
  await update($, seenAtom, list => [...new Set([...list, ...fresh.map(id => `${who}|${id}`)])])
  const notes = await read($, notesAtom)
  const handed = fresh
    .map(id => arrivalNote(map, idx, id, notes[id]))
    .filter((x): x is string => x !== null)
  // A subagent starts with no picture of the project: its first arrival
  // brings the index of features too. The main conversation gets the index
  // with the session's first prompt.
  if (who !== MAIN_LOOP && !(await read($, briefedAtom)).includes(who)) {
    await update($, briefedAtom, list => [...list, who])
    handed.unshift(featureIndex(map, idx))
  }

  return handed.join('\n\n')
}

// An edit Claude just made: find the block that owns the file and log it.
async function noteEdit($: EngineInterface, path: string, who: string): Promise<void> {
  const map = await read($, mapAtom)
  const file = map ? await projectFile($, path) : null
  if (!map || file === null || file.startsWith('.codeblocks/')) return
  const owner = ownerOf(map, file)
  if (owner === undefined) return
  // Green means tested as it stands: an edit puts the block back to yellow.
  const isTester = runOf(await read($, testsAtom), who) !== undefined
  if (!isTester && map.blocks.find(b => b.id === owner)?.status === 'working') {
    await setStatus($, owner, 'untested', 'claude', `changed since it was tested (${file})`)
  }
  // The map shows what changed since the block was last tested or looked at.
  // A file the map has never seen is a new one: it joins the block.
  if (!isTester) {
    const isKnown = map.blocks.some(b => b.files.includes(file))
    await update($, mapAtom, cur =>
      cur && {
        ...cur,
        blocks: cur.blocks.map(b =>
          b.id === owner
            ? {
                ...b,
                files: isKnown ? b.files : [...b.files, file],
                changed: [...new Set([...(b.changed ?? []), file])].slice(-CHANGED_KEPT),
              }
            : b,
        ),
      },
    )
    const saved = await read($, mapAtom)
    if (saved) await save($, MAP_FILE, saved)
  }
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

// "Looked at": the block and everything inside it stop showing as new or changed.
async function markSeen($: EngineInterface, blockId: string): Promise<void> {
  const map = await read($, mapAtom)
  if (!map) return
  const inside = new Set(indexMap(map).subtree(blockId))
  await update($, mapAtom, cur =>
    cur && {
      ...cur,
      blocks: cur.blocks.map(b => {
        if (!inside.has(b.id) || (!b.isNew && !b.changed?.length)) return b
        const { isNew: _new, changed: _changed, ...rest } = b

        return rest
      }),
    },
  )
  const saved = await read($, mapAtom)
  if (saved) await save($, MAP_FILE, saved)
}

let lastSync = 0

// Compares the project's files with the map. New files join the block that
// owns their folder, or start a new block when the folder is new; files that
// are gone leave the map. No model is asked: Re-map does the naming.
async function syncFiles($: EngineInterface, isForced = false): Promise<void> {
  if (!isForced && Date.now() - lastSync < SYNC_EVERY_MS) return
  lastSync = Date.now()
  const map = await read($, mapAtom)
  if (!map) return
  const now = new Set(await listSourceFiles($, await $.session.root()))
  // An empty list is a failed listing, not an emptied project.
  if (now.size === 0) return
  const known = new Set(map.blocks.flatMap(b => b.files))
  const added = [...now].filter(f => !known.has(f)).sort()
  const gone = [...known].filter(f => !now.has(f))
  if (added.length === 0 && gone.length === 0) return

  let blocks: Block[] = map.blocks.map(b => ({
    ...b,
    files: b.files.filter(f => now.has(f)),
    ...(b.changed ? { changed: b.changed.filter(f => now.has(f)) } : {}),
  }))
  const dirOf = (f: string) => (f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '')
  for (const file of added) {
    const dir = dirOf(file)
    // The block that owns most of this very folder takes the file.
    const tally = new Map<string, number>()
    for (const b of blocks) {
      const n = b.files.filter(f => dirOf(f) === dir).length
      if (n > 0) tally.set(b.id, n)
    }
    let owner = [...tally.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
    if (owner === undefined) {
      // A folder the map has never seen: a new block, to be named by a re-map.
      const leaf = dir === '' ? 'root' : dir.slice(dir.lastIndexOf('/') + 1)
      owner = `new-${(dir === '' ? 'root' : dir).toLowerCase().replace(/[^a-z0-9]+/g, '-')}`
      if (!blocks.some(b => b.id === owner)) {
        blocks.push({
          id: owner,
          name: leaf[0]?.toUpperCase() + leaf.slice(1).replace(/[-_.]+/g, ' '),
          parent: null,
          summary: `New files under ${dir === '' ? 'the project root' : `${dir}/`}, added since the map was made. Re-map to have Claude name and place them.`,
          files: [],
          isNew: true,
        })
      }
    }
    blocks = blocks.map(b =>
      b.id === owner
        ? {
            ...b,
            files: [...b.files, file],
            changed: [...new Set([...(b.changed ?? []), file])].slice(-CHANGED_KEPT),
          }
        : b,
    )
  }
  // A block that lost every file, and holds no other block, has nothing to show.
  for (let pass = 0; pass < 4; pass++) {
    const before = blocks.length
    blocks = blocks.filter(b => b.files.length > 0 || blocks.some(k => k.parent === b.id))
    if (blocks.length === before) break
  }
  const kept = new Set(blocks.map(b => b.id))
  const next: FeatureMap = {
    ...map,
    blocks,
    edges: map.edges.filter(e => kept.has(e.from) && kept.has(e.to)),
    coverage: { total: now.size, assigned: now.size, unassigned: [] },
  }
  await update($, mapAtom, () => next)
  await save($, MAP_FILE, next)
}

const isNewer = (latest: string, current: string) => {
  const a = latest.split('.').map(n => Number.parseInt(n, 10) || 0)
  const b = current.split('.').map(n => Number.parseInt(n, 10) || 0)
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0)
  }

  return false
}

// Asks GitHub, at most once a week, whether a newer version was released.
// Offline, or with no repository named in the manifest, it says nothing.
async function checkRelease($: EngineInterface): Promise<void> {
  try {
    const manifest = JSON.parse(
      await $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`),
    ) as { version?: string; repository?: string }
    const repo = /github\.com\/([^/]+\/[^/.]+)/.exec(manifest.repository ?? '')?.[1]
    const current = manifest.version
    if (!repo || !current) return
    const checked = Number((await $.store.get('release-checked')) ?? 0)
    const cached = await $.store.get('release-latest')
    let latest = typeof cached === 'string' ? cached : ''
    if (Date.now() - checked > RELEASE_CHECK_MS) {
      const res = await $.http.fetch(
        `https://raw.githubusercontent.com/${repo}/main/plugins/${$.plugin.name}/.claude-plugin/plugin.json`,
      )
      if (res.ok) {
        latest = String((JSON.parse(res.text) as { version?: string }).version ?? '')
        await $.store.set('release-latest', latest)
      }
      await $.store.set('release-checked', Date.now())
    }
    await update($, releaseAtom, () => (isNewer(latest, current) ? { current, latest } : null))
  } catch {
    // No connection, or nothing to compare: no notice.
  }
}

// Ends one test, or with no block named every test and the line. A stopped
// agent is refused any further tool, so it ends at its next step, and its
// result is not recorded.
async function stopTests($: EngineInterface, blockId?: string): Promise<void> {
  const before = await read($, testsAtom)
  const gone = before.running.filter(r => blockId === undefined || r.block === blockId)
  await update($, testsAtom, t => ({
    queue: blockId === undefined ? [] : t.queue.filter(q => q !== blockId),
    running: t.running.filter(r => !gone.some(g => g.block === r.block)),
    isPaused: blockId === undefined ? false : t.isPaused,
    stopped: [...t.stopped, ...gone.map(g => g.agentId).filter(id => id !== '')].slice(-40),
  }))
  for (const run of gone) {
    await clearActivity($, run.agentId)
    await addLog($, run.block, {
      at: new Date().toISOString(),
      kind: 'note',
      by: 'you',
      text: 'Stopped the test before it finished',
    })
  }
}

// What a loop is doing now, for the strip above its feature.
async function setActivity($: EngineInterface, who: string, block: string, text: string): Promise<void> {
  await update($, activityAtom, all => ({ ...all, [who]: { block, text, at: Date.now() } }))
}

async function clearActivity($: EngineInterface, who: string): Promise<void> {
  await update($, activityAtom, all => {
    if (!(who in all)) return all
    const { [who]: _gone, ...rest } = all

    return rest
  })
}

// Starts a test of one block now: its own agent, whatever else is running.
async function startTest($: EngineInterface, blockId: string): Promise<void> {
  const map = await read($, mapAtom)
  if (!map || (await read($, testsAtom)).running.some(r => r.block === blockId)) return
  // Claim the block before the agent exists, so two presses start one test.
  await update($, testsAtom, t =>
    t.running.some(r => r.block === blockId)
      ? t
      : {
          ...t,
          queue: t.queue.filter(q => q !== blockId),
          running: [...t.running, { block: blockId, agentId: '', startedAt: Date.now(), isRecorded: false }],
        },
  )
  const drop = () =>
    update($, testsAtom, t => ({ ...t, running: t.running.filter(r => r.block !== blockId) }))
  const idx = indexMap(map)
  let guide = ''
  try {
    const path = `${await $.session.root()}/${TESTING_GUIDE}`
    if (await $.fs.exists(path)) guide = await $.fs.read(path)
  } catch {
    // No project-wide testing note: the agent works it out.
  }
  const brief = testBrief(map, idx, blockId, guide)
  const name = idx.byId.get(blockId)?.name ?? blockId
  if (brief === null) {
    await drop()

    return
  }
  const description = `Test ${name} (CodeBlocks)`
  let started: { agentId?: string; deny?: string }
  try {
    started = await $.agent.spawn({ prompt: brief, description })
    // The answer may name no agent: find the one just started by its description.
    if (started.deny === undefined && started.agentId === undefined) {
      const taken = new Set((await read($, testsAtom)).running.map(r => r.agentId))
      const all = await $.agent.list()
      started = {
        agentId: [...all].reverse().find(a => a.description === description && !taken.has(a.id))?.id,
      }
    }
  } catch (err) {
    started = { deny: err instanceof Error ? err.message : 'the agent could not be started' }
  }
  if (started.agentId === undefined) {
    await drop()
    await addLog($, blockId, {
      at: new Date().toISOString(),
      kind: 'note',
      by: 'claude',
      text: `The test could not start: ${started.deny ?? 'no agent was started'}`,
    })

    return
  }
  const agentId = started.agentId
  // Stopped while it was starting: the agent is told to stop as soon as it acts.
  if (!(await read($, testsAtom)).running.some(r => r.block === blockId)) {
    await update($, testsAtom, t => ({ ...t, stopped: [...t.stopped, agentId].slice(-40) }))

    return
  }
  await update($, testsAtom, t => ({
    ...t,
    running: t.running.map(r => (r.block === blockId ? { ...r, agentId } : r)),
  }))
  await setActivity($, agentId, blockId, 'starting…')
  await addLog($, blockId, { at: new Date().toISOString(), kind: 'note', by: 'you', text: 'Started a test' })
}

// "Test all": puts blocks in line and starts as many as the line allows.
async function queueTests($: EngineInterface, ids: string[]): Promise<void> {
  await update($, testsAtom, t => {
    const fresh = ids.filter(id => !t.queue.includes(id) && !t.running.some(r => r.block === id))

    return fresh.length ? { ...t, queue: [...t.queue, ...fresh] } : t
  })
  await pumpTests($)
}

// Starts waiting tests while the line has room and is not paused.
async function pumpTests($: EngineInterface): Promise<void> {
  for (let guard = 0; guard < 50; guard++) {
    const tests = await read($, testsAtom)
    const next = tests.queue[0]
    if (tests.isPaused || next === undefined || tests.running.length >= MAX_FROM_LINE) return
    await update($, testsAtom, t => ({ ...t, queue: t.queue.filter(q => q !== next) }))
    await startTest($, next)
  }
}

// A tool call about to run, as a line for the strip: which feature, doing what.
async function showWork(
  $: EngineInterface,
  who: string,
  tool: string,
  args: Record<string, unknown>,
): Promise<void> {
  const map = await read($, mapAtom)
  if (!map) return
  const tests = await read($, testsAtom)
  const mine = (await read($, activityAtom))[who]
  const path = args.file_path ?? args.notebook_path
  const file = typeof path === 'string' ? await projectFile($, path) : null
  const short = (text: string) => cutStart(text, FILE_IN_SLOT)
  if (file !== null && !file.startsWith('.codeblocks/')) {
    const owner = ownerOf(map, file)
    if (owner === undefined) return
    const verb = EDIT_TOOLS.has(tool) ? 'editing' : 'reading'
    // A test agent stays on the feature it tests, whatever file it opens.
    const block = runOf(tests, who)?.block ?? owner

    return setActivity($, who, block, `${verb} ${short(file)}`)
  }
  // A command or a search has no file: it belongs to the feature in hand.
  const block = runOf(tests, who)?.block ?? mine?.block
  if (block === undefined) return
  if (tool === 'Bash' && typeof args.command === 'string') {
    return setActivity($, who, block, `running ${commandShown(args.command, await $.session.root())}`)
  }
  if (tool === 'Grep' || tool === 'Glob') return setActivity($, who, block, 'searching')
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

        if (!old) return before.size > 0 ? { ...b, isNew: true } : b

        return old.status ? { ...b, status: old.status, statusNote: old.statusNote } : b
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
        "goes in that feature's log. When you learned something a later session should know about a " +
        'feature (how it works, a trap, a decision and why), put it in "learned": it is added to that ' +
        "feature's notes, which you are handed the next time you open one of its files. " +
        'Block ids and names are in .codeblocks/map.json.',
      inputSchema: {
        type: 'object',
        required: ['updates'],
        properties: {
          updates: {
            type: 'array',
            items: {
              type: 'object',
              required: ['block'],
              properties: {
                block: { type: 'string', description: 'Block id (e.g. "auth.login") or name' },
                status: { type: 'string', enum: STATUSES },
                note: { type: 'string', description: 'What was done or how it was tested' },
                learned: {
                  type: 'string',
                  description: 'One thing worth knowing next time, kept in the feature notes',
                },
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
    const notes = await loadNotes($, map)
    await update($, notesAtom, () => notes)
    await update($, briefedAtom, () => [])
    await clearActivity($, MAIN_LOOP)
    if (map) void $.ui.open({ id: PANE, title: TITLE })
    // Files added or removed while no session was open show up now.
    void syncFiles($, true).catch(() => undefined)
    void checkRelease($)

    // Keep the pane in step with the files: Claude, or you, may edit them.
    let seen = ''
    await $.clock.every(WATCH_MS, async () => {
      try {
        // Drop what has gone quiet, so no strip is left spinning for good.
        const now = Date.now()
        const quiet = Object.entries(await read($, activityAtom))
          .filter(([, a]) => now - a.at > ACTIVITY_STALE_MS)
          .map(([who]) => who)
        const tests = await read($, testsAtom)
        for (const who of quiet) {
          if (runOf(tests, who) === undefined) await clearActivity($, who)
        }
        for (const gone of tests.running.filter(r => now - r.startedAt > TEST_STALE_MS)) {
          await update($, testsAtom, t => ({
            ...t,
            running: t.running.filter(r => r.block !== gone.block),
          }))
          await clearActivity($, gone.agentId)
          await addLog($, gone.block, {
            at: new Date().toISOString(),
            kind: 'note',
            by: 'claude',
            text: 'The test never reported back and was given up on.',
          })
          await pumpTests($)
        }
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
    await syncFiles($, true).catch(() => undefined)
    const testArg = /^test\b\s*(.*)$/i.exec(e.args.trim())
    if (testArg) {
      const want = (testArg[1] ?? '').trim()
      const map = saved ?? (await read($, mapAtom))
      if (!map) return { text: 'No feature map yet. Run /codeblocks map first.', isTextDisplayOnly: true }
      const idx = indexMap(map)
      const q = want.toLowerCase()
      const targets =
        want === '' || q === 'all'
          ? (idx.children.get(null) ?? []).filter(id => statusOf(idx, idx.subtree(id)) === 'untested')
          : [
              (
                map.blocks.find(b => b.id === want) ??
                map.blocks.find(b => b.name.toLowerCase() === q) ??
                map.blocks.find(b => b.id.includes(q) || b.name.toLowerCase().includes(q))
              )?.id,
            ].filter((id): id is string => id !== undefined)
      if (targets.length === 0) {
        return {
          text: want === '' || q === 'all' ? 'Nothing needs testing.' : `No feature matches "${want}".`,
          isTextDisplayOnly: true,
        }
      }
      if (targets.length === 1) void startTest($, targets[0] as string)
      else void queueTests($, targets)

      return {
        text: `Testing ${targets.map(id => idx.byId.get(id)?.name ?? id).join(', ')}, each with its own agent. Progress shows in the CodeBlocks pane.`,
        isTextDisplayOnly: true,
      }
    }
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
    // A new request: every feature's notes may be handed over once more.
    await update($, seenAtom, () => [])
    const map = e.command === undefined && e.isMeta !== true ? await read($, mapAtom) : null
    if (!map) return next(e)
    const idx = indexMap(map)
    const extra: string[] = []
    // The overarching file: one line per feature, with the session's first
    // prompt, so Claude can go straight to the feature it needs.
    if (!(await read($, briefedAtom)).includes(MAIN_LOOP)) {
      await update($, briefedAtom, list => [...list, MAIN_LOOP])
      extra.push(featureIndex(map, idx))
    }
    // An error pasted into the message: the feature it points at goes to Broken.
    if (!FIX_PROMPT.test(text)) {
      extra.push(...(await catchFaults($, e.text, { from: 'you' }).catch(() => [] as string[])))
    }
    // While a block is focused, Claude reads its context pack beside the prompt.
    const focus = await read($, focusAtom)
    const pack = focus !== null ? contextPack(map, idx, focus) : null
    if (!pack || focus === null) {
      return next(extra.length ? { ...e, context: [...(e.context ?? []), ...extra] } : e)
    }
    // The focused feature's notes ride along, so they are not handed over twice.
    const kept = ((await read($, notesAtom))[focus] ?? '').trim()
    await update($, seenAtom, () => idx.ancestors(focus).map(id => `${MAIN_LOOP}|${id}`))
    const withNotes = `${pack}\n\nNotes kept for this feature (${noteFile(focus)}):\n${kept === '' ? 'None yet.' : kept.slice(0, 6000)}`

    return next({ ...e, context: [...(e.context ?? []), ...extra, withNotes] })
  })

  // While a block is focused, an edit to an unrelated block's file is put to
  // the person. This only ever tightens: a deny from anyone else stands.
  on('tool.check', async ($, e, next) => {
    // A test the person stopped runs nothing more.
    if (e.agentId !== undefined && (await read($, testsAtom)).stopped.includes(e.agentId)) {
      return {
        decision: 'deny' as const,
        reason: 'The user stopped this test. Run nothing else and end now with one line.',
      }
    }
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
    const args = e as unknown as Record<string, unknown>
    const who = typeof args.agentId === 'string' ? args.agentId : MAIN_LOOP
    const path = args.file_path ?? args.notebook_path
    // Show what is being cooked while the call runs, not after it.
    await showWork($, who, e.tool, args).catch(() => undefined)
    const ran = await next(e)
    // A command that printed an error naming a project file: that feature is
    // broken. A test agent is left alone; it gives its own verdict.
    if (e.tool === 'Bash') {
      if (ran.deny !== undefined || ran.isReadOnly === true) return ran
      const record = (ran.isError === true ? undefined : ran.result) as
        | { stdout?: unknown; stderr?: unknown; backgroundTaskId?: unknown }
        | undefined
      const command = typeof args.command === 'string' ? sameCommand(args.command) : ''
      // A command sent to the background has not printed its result yet.
      const isWaiting = args.run_in_background === true || typeof record?.backgroundTaskId === 'string'
      if (command === '' || isWaiting || runOf(await read($, testsAtom), who) !== undefined) return ran
      // Reading or searching the code is not running it.
      if (ran.isError !== true && LOOKS_ONLY.test(command)) return ran
      const output =
        ran.text ?? [record?.stdout, record?.stderr].filter(t => typeof t === 'string').join('\n')
      const said = await catchFaults($, output, {
        from: 'command',
        command,
        hasFailed: ran.isError === true,
      }).catch(() => [] as string[])

      return said.length > 0 ? { ...ran, context: [...(ran.context ?? []), said.join('\n')] } : ran
    }
    if (!ARRIVAL_TOOLS.has(e.tool) || ran.deny !== undefined || ran.isError === true) return ran
    if (typeof path !== 'string') return ran
    if (EDIT_TOOLS.has(e.tool)) void noteEdit($, path, who).catch(() => undefined)
    // The first file Claude opens in a feature brings that feature's notes.
    const handed = await arrive($, path, who).catch(() => null)

    return handed ? { ...ran, context: [...(ran.context ?? []), handed] } : ran
  })


  // A turn is over: that loop is no longer cooking anything.
  on('turn.complete', async ($, e, next) => {
    await clearActivity($, e.agentId ?? MAIN_LOOP).catch(() => undefined)
    // Whatever the turn created or deleted is on the map before you look.
    if (e.agentId === undefined) void syncFiles($).catch(() => undefined)

    return next(e)
  })

  // A test agent finished. Its result is on the map already (or it left
  // none); the report itself stays out of the conversation.
  on('agent.report', async ($, e, next) => {
    const tests = await read($, testsAtom)
    if (tests.stopped.includes(e.agentId)) {
      await update($, testsAtom, t => ({ ...t, stopped: t.stopped.filter(id => id !== e.agentId) }))

      return { consumed: 'This CodeBlocks test was stopped by the user.' }
    }
    const done = runOf(tests, e.agentId)
    if (!done) return next(e)
    await update($, testsAtom, t => ({
      ...t,
      running: t.running.filter(r => r.agentId !== e.agentId),
    }))
    await clearActivity($, e.agentId)
    if (!done.isRecorded) {
      await addLog($, done.block, {
        at: new Date().toISOString(),
        kind: 'note',
        by: 'claude',
        text: `The test ended without a result (${e.status})${e.text.trim() ? `: ${e.text.trim().replace(/\s+/g, ' ').slice(0, 220)}` : '.'}`,
      })
    }
    // The next test starts from a timer, once this hook has returned: an agent
    // started while a report is being handled would count as nested under it.
    await $.clock.after(NEXT_TEST_MS, () => pumpTests($).catch(() => undefined))

    return { consumed: 'CodeBlocks shows this test result in its pane.' }
  }).catch(($, e, next) => next(e))

  on('tool.run', { tool: 'mcp__codeblocks-pane__update_blocks' }, async ($, e) => {
    const map = await read($, mapAtom)
    if (!map) return { result: 'No CodeBlocks map for this project yet. Ask the user to run /codeblocks map.' }
    const updates = (e as unknown as { updates?: unknown }).updates
    if (!Array.isArray(updates)) return { result: 'Give "updates": a list of { block, status?, note }.' }
    const caller = (e as unknown as { agentId?: unknown }).agentId
    const line = await read($, testsAtom)
    if (typeof caller === 'string' && line.stopped.includes(caller)) {
      return { result: 'This test was stopped by the user. Nothing was recorded.' }
    }
    const isTester = runOf(line, caller) !== undefined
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
      const learned = typeof raw.learned === 'string' ? raw.learned.trim().slice(0, 600) : ''
      if (learned !== '') {
        await learn($, block, learned)
        lines.push(`${block.name}: saved to its notes.`)
      }
      if (isStatus(raw.status)) {
        // A test agent's verdict: the line knows the test left a result.
        await update($, testsAtom, t =>
          runOf(t, caller)
            ? {
                ...t,
                running: t.running.map(r => (r.agentId === caller ? { ...r, isRecorded: true } : r)),
              }
            : t,
        )
        await setStatus($, block.id, raw.status, 'claude', note || undefined)
        // A test checks the block as it stands: nothing is "changed since" any more.
        if (isTester) await markSeen($, block.id)
        lines.push(`${block.name}: marked ${STATUS_WORD[raw.status]}.`)
      } else if (note !== '') {
        await addLog($, block.id, { at: new Date().toISOString(), kind: 'note', by: 'claude', text: note })
        lines.push(`${block.name}: note logged.`)
      }
    }

    return { result: lines.join('\n') || 'Nothing to update.' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Progress, Markdown } = $.ui.resolve(e)
    const map = await read($, mapAtom)
    const nav = await read($, navAtom)
    const job = await read($, jobAtom)
    const log = await read($, logAtom)
    const savedFocus = await read($, focusAtom)
    const notes = await read($, notesAtom)
    const activity = await read($, activityAtom)
    const tests = await read($, testsAtom)
    const release = await read($, releaseAtom)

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

    // What is being cooked right now, and where.
    const nameOf = (id: string) => idx.byId.get(id)?.name ?? id
    const isWithin = (blockId: string, featureId: string) => idx.ancestors(blockId).includes(featureId)
    const runs = tests.running
    const doing = (run: TestRun) => activity[run.agentId]?.text ?? 'starting…'
    const working = Object.entries(activity)
      .filter(([who, a]) => runOf(tests, who) === undefined && idx.byId.has(a.block))
      .map(([, a]) => a)
    const overlaps = (a: string, b: string) => isWithin(a, b) || isWithin(b, a)
    const isLinedUp = (id: string) =>
      tests.queue.some(q => overlaps(q, id)) || runs.some(r => overlaps(r.block, id))
    // What has changed in a block and everything inside it.
    const changedIn = (id: string) =>
      idx.subtree(id).flatMap(x => idx.byId.get(x)?.changed ?? [])
    const isNewHere = (id: string) => idx.subtree(id).some(x => idx.byId.get(x)?.isNew === true)
    // The errors caught in a block and everything inside it.
    const faultsIn = (id: string) =>
      idx.subtree(id).flatMap(x => {
        const owner = idx.byId.get(x)

        return owner?.error ? [{ block: owner, fault: owner.error }] : []
      })
    // Why a broken block is broken when no error was caught: the note a
    // person or a test left with the verdict.
    const brokenNote = (id: string) =>
      idx.subtree(id).map(x => idx.byId.get(x)).find(b => b?.status === 'broken' && b.statusNote)?.statusNote
    const askFix = (items: { block: Block; fault: Fault }[]) =>
      $.prompt.submit({ text: fixBrief(items) }).then(() => undefined)
    const faultCount = map.blocks.filter(b => b.error).length
    // The slot to the right of a feature's button: its test in flight (with a
    // way to stop it), Claude at work, its place in line, or the button that
    // starts a test.
    const live = (feature: MapNode) => {
      const run = runs.find(r => isWithin(r.block, feature.id))
      if (run) {
        return (
          <Box flexDirection="column" gap="sm" width={LIVE_WIDTH}>
            <Progress label="Testing" />
            <Text dimColor size="caption" maxLines={LIVE_LINES}>{doing(run)}</Text>
            <Box flexDirection="row">
              <Button key={`stop:${feature.id}`} onPress={() => stopTests($, run.block)}>
                Stop
              </Button>
            </Box>
          </Box>
        )
      }
      const place = tests.queue.findIndex(q => isWithin(q, feature.id))
      if (place >= 0) {
        return (
          <Text dimColor size="caption">
            {tests.isPaused ? 'Paused' : 'Waiting to be tested'} · {place + 1} in line
          </Text>
        )
      }
      const here = working.find(a => isWithin(a.block, feature.id))
      const faults = feature.status === 'broken' ? faultsIn(feature.id) : []
      // What to do next with it: test what is untested, fix what threw.
      const test =
        feature.status === 'untested' ? (
          <Box flexDirection="row">
            <Button key={`test:${feature.id}`} onPress={() => void startTest($, feature.id)}>
              Test this feature
            </Button>
          </Box>
        ) : faults.length > 0 ? (
          <Box flexDirection="row">
            <Button key={`fix:${feature.id}`} onPress={() => askFix(faults)}>
              Have Claude fix it
            </Button>
          </Box>
        ) : null
      if (!here) return test

      // Claude is in this feature now: say so, and keep the Test button in reach.
      return (
        <Box flexDirection="column" gap="sm" width={LIVE_WIDTH}>
          <Progress label="Claude is working here" />
          <Text dimColor size="caption" maxLines={LIVE_LINES}>{here.text}</Text>
          {test}
        </Box>
      )
    }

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

    const changedCount = features.filter(f => changedIn(f.id).length > 0).length
    const newCount = features.filter(f => isNewHere(f.id)).length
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
          onPress={() => {
            // The notes file may have been edited since it was last read.
            if (!isPicked) void refreshNote($, node.id)

            return go({ view, selected: isPicked ? null : node.id })
          }}
        >
          <Box
            flexDirection="column"
            borderStyle={isPicked ? 'bold' : 'round'}
            borderColor={STATUS_COLOR[node.status]}
            paddingX="lg"
            paddingY="sm"
            minWidth={node.depth === 1 ? CARD_MIN : PART_MIN}
          >
            <Text weight="semibold" size={node.depth === 1 ? 'heading' : 'body'}>
              {isPicked ? '▸ ' : ''}
              {node.block.name}
            </Text>
            <Text size="caption">
              <Text color={STATUS_COLOR[node.status]}>●</Text> {STATUS_WORD[node.status]}
              <Text dimColor> · {plural(node.files, 'file')}</Text>
            </Text>
            {node.status === 'broken' && faultsIn(node.id).length > 0 ? (
              <Box flexDirection="column" width={CARD_TEXT}>
                <Text size="caption" color="error" maxLines={2}>
                  Error · {cut(faultsIn(node.id)[0]?.fault.text ?? '', FAULT_ON_CARD)}
                </Text>
                <Text dimColor mono size="caption" maxLines={1}>
                  {cutStart(faultPlace(faultsIn(node.id)[0]?.fault ?? { file: '' }), PLACE_ON_CARD)}
                </Text>
                {faultsIn(node.id).length > 1 ? (
                  <Text dimColor size="caption">and {faultsIn(node.id).length - 1} more</Text>
                ) : null}
              </Box>
            ) : node.status === 'broken' && brokenNote(node.id) ? (
              <Box flexDirection="column" width={CARD_TEXT}>
                <Text size="caption" color="error" maxLines={2}>
                  {cut(brokenNote(node.id) ?? '', FAULT_ON_CARD + 8)}
                </Text>
              </Box>
            ) : null}
            {isNewHere(node.id) || changedIn(node.id).length > 0 ? (
              <Text size="caption" weight="semibold" color="warning">
                {isNewHere(node.id) ? 'NEW' : ''}
                {isNewHere(node.id) && changedIn(node.id).length > 0 ? ' · ' : ''}
                {changedIn(node.id).length > 0
                  ? `changed · ${plural(changedIn(node.id).length, 'file')}`
                  : ''}
              </Text>
            ) : null}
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
            <Box flexDirection="row" flexWrap="wrap" gap="sm">
              {block.id === focus ? (
                <Button key="unfocus" onPress={() => setFocus($, null)}>Release Claude</Button>
              ) : (
                <Button key="focus" variant="primary" onPress={() => setFocus($, block.id)}>
                  Focus Claude here
                </Button>
              )}
              {!isLinedUp(block.id) && (
                <Button key="test-picked" onPress={() => void startTest($, block.id)}>
                  {picked.status === 'untested' ? 'Test this' : 'Test again'}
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
          {faultsIn(block.id).slice(0, FAULTS_SHOWN).map(({ block: owner, fault }) => (
            <Box flexDirection="column" gap="sm">
              <Text size="caption" weight="semibold" color="error">
                ERROR CAUGHT{owner.id !== block.id ? ` IN ${owner.name.toUpperCase()}` : ''}
              </Text>
              <Text>{fault.text}</Text>
              <Text mono size="footnote" wrap="truncate-start">{faultPlace(fault)}</Text>
              <Text dimColor size="caption">
                {when(fault.at)} ·{' '}
                {fault.from === 'you' ? 'from your message' : `from the command ${cut(fault.command ?? '', 80)}`}
              </Text>
              <Box flexDirection="column">
                {fault.excerpt.split('\n').slice(0, EXCERPT_SHOWN).map(line => (
                  <Text dimColor mono size="footnote">{line === '' ? ' ' : line}</Text>
                ))}
              </Box>
              <Box flexDirection="row" flexWrap="wrap" gap="sm">
                <Button key={`fix-error:${owner.id}`} onPress={() => askFix([{ block: owner, fault }])}>
                  Have Claude fix it
                </Button>
                <Button
                  key={`dismiss-error:${owner.id}`}
                  onPress={() =>
                    setStatus($, owner.id, 'untested', 'you', 'error dismissed').then(() => undefined)
                  }
                >
                  Dismiss
                </Button>
              </Box>
              <Text dimColor size="caption">
                {fault.from === 'command'
                  ? 'It clears by itself when that command stops failing here. Dismiss puts the feature back to needs testing.'
                  : 'Dismiss puts the feature back to needs testing; so does a test.'}
              </Text>
            </Box>
          ))}
          {faultsIn(block.id).length > FAULTS_SHOWN && (
            <Text dimColor size="caption">
              and {plural(faultsIn(block.id).length - FAULTS_SHOWN, 'more error')} in its parts
            </Text>
          )}
          {(isNewHere(block.id) || changedIn(block.id).length > 0) && (
            <Box flexDirection="column" gap="sm">
              <Text size="caption" weight="semibold" color="warning">
                {isNewHere(block.id) ? 'NEW SINCE YOU LAST LOOKED' : 'CHANGED SINCE YOU LAST LOOKED'}
              </Text>
              {changedIn(block.id).slice(0, 12).map(file => (
                <Text mono size="footnote" wrap="truncate-start">{file}</Text>
              ))}
              {changedIn(block.id).length > 12 && (
                <Text dimColor size="caption">and {changedIn(block.id).length - 12} more</Text>
              )}
              <Box flexDirection="row">
                <Button key="seen" onPress={() => markSeen($, block.id)}>Mark as seen</Button>
              </Box>
            </Box>
          )}
          <Box flexDirection="column" gap="sm">
            <Text dimColor size="caption" weight="semibold">NOTES</Text>
            {(notes[block.id] ?? '').trim() === '' ? (
              <Text dimColor size="footnote">
                No notes yet. Claude is handed a feature's notes the first time
                it opens one of its files, and adds to them as it learns.
              </Text>
            ) : (
              <Markdown
                text={
                  (notes[block.id] as string).length > NOTES_SHOWN
                    ? `${(notes[block.id] as string).slice(0, NOTES_SHOWN)}\n\n…the rest is in ${noteFile(block.id)}`
                    : (notes[block.id] as string)
                }
              />
            )}
            <Box flexDirection="row">
              <Button
                key="write-notes"
                onPress={() =>
                  $.prompt
                    .submit({
                      text:
                        `Write the CodeBlocks notes for the feature "${block.name}" (\`${block.id}\`). ` +
                        `Read its files (listed for that id in .codeblocks/map.json), then write ${noteFile(block.id)}: ` +
                        'what the feature does, how it works, and what to watch out for when changing it, in under 40 lines. ' +
                        'Keep anything already in the file that is still true.',
                    })
                    .then(() => undefined)
                }
              >
                {(notes[block.id] ?? '').trim() === ''
                  ? 'Have Claude write the notes'
                  : 'Have Claude update the notes'}
              </Button>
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
                  {item.kind === 'edit'
                    ? ''
                    : item.kind === 'error'
                      ? `Error caught${item.by === 'you' ? ' in your message' : ''}: `
                      : `${item.by === 'you' ? 'You' : 'Claude'}: `}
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
        {release !== null && (
          <Box flexDirection="column" gap="sm">
            <Text>
              <Text weight="semibold">Version {release.latest} is out.</Text> You have{' '}
              {release.current}.
            </Text>
            <Box flexDirection="row">
              <Button
                key="copy-update"
                onPress={async () => {
                  await $.ui.copy({ text: UPDATE_COMMAND })
                  $.ui.toast('Copied. Run it in a terminal, then restart Claude Code.')
                }}
              >
                Copy the update command
              </Button>
            </Box>
          </Box>
        )}
        {faultCount > 0 && (
          <Text size="caption" color="error">
            {plural(faultCount, 'error')} caught · under Broken, with the line that failed
          </Text>
        )}
        {(newCount > 0 || changedCount > 0) && (
          <Text size="caption" color="warning">
            Since you last looked: {plural(changedCount, 'feature')} changed
            {newCount > 0 ? ` · ${newCount} new` : ''}
          </Text>
        )}
        {(runs.length > 0 || working.length > 0 || tests.queue.length > 0) && (
          <Box flexDirection="column" gap="sm">
            <Text dimColor size="caption" weight="semibold">NOW</Text>
            {runs.map(run => (
              <Progress label={`Testing ${nameOf(run.block)} · ${doing(run)}`} />
            ))}
            {working.map(a => (
              <Progress label={`Claude is working on ${nameOf(a.block)} · ${a.text}`} />
            ))}
            {(runs.length > 0 || tests.queue.length > 0) && (
              <Box flexDirection="column" gap="sm">
                {(tests.queue.length > 0 || tests.isPaused) && (
                  <Text dimColor size="caption">
                    {tests.isPaused ? 'Paused · ' : ''}
                    {plural(tests.queue.length, 'feature')} waiting to be tested
                  </Text>
                )}
                <Box flexDirection="row" flexWrap="wrap" gap="sm">
                  {tests.isPaused ? (
                    <Button
                      key="tests-continue"
                      variant="primary"
                      onPress={async () => {
                        await update($, testsAtom, t => ({ ...t, isPaused: false }))
                        await pumpTests($)
                      }}
                    >
                      Continue
                    </Button>
                  ) : tests.queue.length > 0 ? (
                    <Button
                      key="tests-pause"
                      onPress={() => update($, testsAtom, t => ({ ...t, isPaused: true }))}
                    >
                      Pause
                    </Button>
                  ) : null}
                  <Button key="tests-stop" onPress={() => stopTests($)}>
                    {runs.length + tests.queue.length > 1 ? 'Stop all' : 'Stop'}
                  </Button>
                </Box>
                {tests.queue.length > 0 && (
                  <Text dimColor size="caption">
                    Pause lets the tests in flight finish and starts none from the line.
                  </Text>
                )}
              </Box>
            )}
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
          const testable = group === 'untested' ? inGroup.filter(f => !isLinedUp(f.id)) : []

          return (
            <Box flexDirection="column" gap="md">
              <Box flexDirection="row" justifyContent="space-between" alignItems="center">
                <Text weight="semibold">
                  <Text color={STATUS_COLOR[group]}>●</Text> {GROUP_TITLE[group]}{' '}
                  <Text dimColor>· {plural(inGroup.length, 'feature')}</Text>
                </Text>
                {testable.length > 1 && (
                  <Button
                    key="test-all"
                    onPress={() => void queueTests($, testable.map(f => f.id))}
                  >
                    Test all
                  </Button>
                )}
              </Box>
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
                    {/* The slot sits to the right of the button; only a pane too
                        narrow for both drops it underneath. */}
                    <Box flexDirection="row" flexWrap="wrap" alignItems="center" gap="lg">
                      {card(feature)}
                      {live(feature)}
                    </Box>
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
