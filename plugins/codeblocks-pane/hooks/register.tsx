import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Activity, Block, Fault, FeatureMap, Fixing, Flag, Job, LineCount, LogEntry, Nav, Quick, Release, Status, TestRun, Tests, Wave } from '../types'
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
  FLAG_MARK,
  FLAGS_MAX,
  allFlagsPass,
  flagsTally,
  flagWord,
  isProven,
  paneLayout,
  readFlagRun,
  snowSvg,
  buildReport,
  contextPack,
  dayLabel,
  dayOf,
  dependentsOf,
  EXPLAIN_RULES,
  explainPrompt,
  faultPlace,
  featureIndex,
  findFaults,
  fixBrief,
  indexMap,
  lineDelta,
  linesShown,
  noteFile,
  outsideFocus,
  PANE_GROUPS,
  paneGroup,
  parseNumstat,
  statusOf,
  sumLines,
  testBrief,
} from './graph'
import type { FixItem, Index, MapNode, PaneGroup } from './graph'
import { cleanupBrief, growthOf, withLeftovers } from './leftovers'
import { buildMap } from './mapping'
import { listSourceFiles, scanProject } from './scan'

const PANE = 'codeblocks'
const TITLE = 'CodeBlocks'
const COMMAND = 'codeblocks'
const MAP_FILE = '.codeblocks/map.json'
const LOG_FILE = '.codeblocks/log.json'
const FOCUS_FILE = '.codeblocks/focus.json'
const REPORTS_DIR = '.codeblocks/reports'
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
const GROUP_TITLE: Record<PaneGroup, string> = {
  fresh: 'New and changed',
  broken: 'Broken',
  untested: 'Needs testing',
  working: 'Working',
}
const GROUP_EMPTY: Record<PaneGroup, string> = {
  fresh: 'Nothing new or changed since you last looked.',
  broken: 'Nothing here.',
  untested: 'Nothing here.',
  working: 'Nothing here.',
}
// The dot of the first group: not a status, so not one of the status colours.
const FRESH_COLOR = '#3b82f6'
const GROUP_COLOR: Record<PaneGroup, string> = { ...STATUS_COLOR, fresh: FRESH_COLOR }
// Leftovers of each kind listed in a feature's details.
const LEFTOVERS_SHOWN = 8
// How much of a feature's changes Claude is given to put into words.
const EXPLAIN_MAX_CHARS = 24_000
const EXPLAIN_FILE_CHARS = 6_000
const EXPLAIN_FILES = 30
// A saved check command: one line, no longer than this.
const PROOF_MAX_CHARS = 300
// Saved commands run by the plugin itself: how many at once, and for how long.
const QUICK_AT_ONCE = 3
const QUICK_TIMEOUT_MS = 180_000
// How many times Claude is asked to fix a feature before the loop gives up.
const FIX_TRIES = 3
// How long the wave stays on a feature at least, so the colours are seen
// changing one after the other: on a feature whose flags it runs, and on one
// it only passes over.
const WAVE_DWELL_MS = 900
const WAVE_PASS_MS = 300
// The snow that falls behind the pane while a wave runs. One drawing, made once.
const SNOW = snowSvg()
// The width of the label column in a feature's details, in cells: the
// longest label, "MAY BE AFFECTED", and the mark before it.
const SECTION_LABEL = 18
// The width of the label column inside a section: "By itself" and a space.
const PAIR_LABEL = 10
// A test file's path beside its label: cut at the start, so the file's name stays.
const FILE_IN_PAIR = 34
const FLAG_NAME_CHARS = 80
const FLAG_TEXT_CHARS = 240
// A file larger than this is not read to count its lines.
const COUNT_MAX_CHARS = 400_000
// New files found on disk whose lines are counted in one pass.
const COUNT_MAX_FILES = 200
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
const NO_QUICK: Record<string, Quick> = {}
const quickAtom = atom({ plugin: 'codeblocks-pane', key: 'quick' } as const, NO_QUICK, { shape: 'quick-1' })
const fixingAtom = atom({ plugin: 'codeblocks-pane', key: 'fixing' } as const, null as Fixing | null, {
  shape: 'fixing-1',
})
const waveAtom = atom({ plugin: 'codeblocks-pane', key: 'wave' } as const, null as Wave | null, {
  shape: 'wave-1',
})
const openFlagAtom = atom({ plugin: 'codeblocks-pane', key: 'openFlag' } as const, '')
const NONE_OPEN: string[] = []
const openSectionsAtom = atom({ plugin: 'codeblocks-pane', key: 'openSections' } as const, NONE_OPEN)
const NONE_TOUCHED: string[] = []
const touchedAtom = atom({ plugin: 'codeblocks-pane', key: 'touched' } as const, NONE_TOUCHED)
const NONE_TRUSTED: string[] = []
const trustedAtom = atom({ plugin: 'codeblocks-pane', key: 'trusted' } as const, NONE_TRUSTED)
const NOT_BUSY = { explaining: [] as string[], isLooking: false, lookedAt: '', reportDay: '' }
const busyAtom = atom({ plugin: 'codeblocks-pane', key: 'busy' } as const, NOT_BUSY, { shape: 'busy-1' })
const reportAtom = atom(
  { plugin: 'codeblocks-pane', key: 'report' } as const,
  null as { day: string; text: string } | null,
  { shape: 'report-1' },
)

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
const FIX_PROMPT = /^Fix the (?:errors? CodeBlocks caught|flags CodeBlocks found)/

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
      .map(b => {
        // A checklist from an earlier version is flags in words only: none of
        // them names a test yet, so none counts.
        const { checks, ...rest } = b as Block & { checks?: { text?: unknown }[] }
        const flags: Flag[] | undefined = Array.isArray(rest.flags)
          ? rest.flags.filter(f => typeof f?.name === 'string')
          : Array.isArray(checks)
            ? checks
                .filter(c => typeof c?.text === 'string')
                .map(c => ({ name: cut(c.text as string, FLAG_NAME_CHARS), checks: c.text as string, expects: '' }))
            : undefined
        const files = rest.files ?? []
        const status = isStatus(rest.status) ? rest.status : undefined
        // No flags, no green: a feature nothing proves goes back to needing a test.
        const isUnproven = status === 'working' && files.length > 0 && !allFlagsPass((flags ?? []).map(f => ({ ...f, stale: false })))

        return {
          ...rest,
          parent: rest.parent ?? null,
          files,
          ...(flags ? { flags } : {}),
          status: isUnproven ? ('untested' as const) : status,
          ...(isUnproven ? { statusNote: 'no flags yet: a test places them' } : {}),
        }
      })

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

// Saves the map as it stands when its turn to be written comes. Two saves
// started at once would each hold the map as it was when they started, and
// the older could land last: the file would then be behind what the pane shows.
let saveLine: Promise<unknown> = Promise.resolve()
// The map file as this plugin last wrote or read it.
let lastMapText = ''
function saveMap($: EngineInterface): Promise<void> {
  const write = async () => {
    const cur = await read($, mapAtom)
    if (!cur) return
    const text = JSON.stringify(cur, null, 2) + '\n'
    await saveText($, MAP_FILE, text)
    lastMapText = text
  }
  const mine = saveLine.then(write, write)
  saveLine = mine.catch(() => undefined)

  return mine
}

// Brings in a map that someone else changed on disk: Claude, or you by hand.
// A file that still holds what this plugin wrote is left alone: reading it
// back could undo a change made since. It waits behind the saves in flight.
function reloadMap($: EngineInterface): Promise<void> {
  const load = async () => {
    const path = `${await $.session.root()}/${MAP_FILE}`
    if (!(await $.fs.exists(path))) return
    const text = await $.fs.read(path)
    if (text === lastMapText) return
    const onDisk = await loadMap($)
    if (!onDisk) return
    lastMapText = text
    await changeMap($, () => onDisk)
  }
  const mine = saveLine.then(load, load)
  saveLine = mine.catch(() => undefined)

  return mine
}

// Every change to the map waits its turn in one line. A change reads the map
// and then writes it, so two made at once would each start from the same map,
// and the second would undo the first.
let mapLine: Promise<unknown> = Promise.resolve()
function changeMap($: EngineInterface, change: (cur: FeatureMap | null) => FeatureMap | null): Promise<void> {
  const write = () => update($, mapAtom, change)
  const mine = mapLine.then(write, write).then(() => undefined)
  mapLine = mine.catch(() => undefined)

  return mine
}

// Writes what a slow job changed, and nothing else. The job read the map
// (`from`), worked for a while, and has the map as it should be (`to`); the
// real map may have moved on meanwhile. Each block gets only the fields the
// job changed, and the blocks it added or dropped are added or dropped.
async function writeChanges($: EngineInterface, from: FeatureMap, to: FeatureMap): Promise<void> {
  const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)
  const patch = (cur: Record<string, unknown>, before: Record<string, unknown>, after: Record<string, unknown>, skip?: string) => {
    const next = { ...cur }
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (key === skip || same(before[key], after[key])) continue
      if (key in after) next[key] = after[key]
      else delete next[key]
    }

    return next
  }
  const was = new Map(from.blocks.map(b => [b.id, b]))
  const will = new Map(to.blocks.map(b => [b.id, b]))
  await changeMap($, cur => {
    if (!cur) return to
    const blocks = cur.blocks
      .filter(b => !was.has(b.id) || will.has(b.id))
      .map(b => {
        const before = was.get(b.id)
        const after = will.get(b.id)

        return before && after && before !== after ? (patch(b, before, after) as Block) : b
      })
    const have = new Set(blocks.map(b => b.id))

    return {
      ...(patch(cur, from, to, 'blocks') as FeatureMap),
      blocks: [...blocks, ...to.blocks.filter(b => !was.has(b.id) && !have.has(b.id))],
    }
  })
  await saveMap($)
}

// Changes blocks on the map, and saves it.
async function editBlocks($: EngineInterface, change: (b: Block) => Block): Promise<void> {
  await changeMap($, cur => cur && { ...cur, blocks: cur.blocks.map(change) })
  await saveMap($)
}

// Sets the status of a block and everything inside it, and logs it.
async function setStatus(
  $: EngineInterface,
  blockId: string,
  status: Status,
  by: LogEntry['by'],
  note?: string,
  // The block alone, not what is inside it: what its own flags reported says
  // nothing of its parts.
  isAlone = false,
): Promise<boolean> {
  const map = await read($, mapAtom)
  if (!map) return false
  const inside = new Set(isAlone ? (map.blocks.some(b => b.id === blockId) ? [blockId] : []) : indexMap(map).subtree(blockId))
  if (inside.size === 0) return false
  await changeMap($, cur =>
    cur && {
      ...cur,
      blocks: cur.blocks.map(b => {
        if (!inside.has(b.id)) return b
        // A verdict from a person or a test replaces a caught error, and
        // answers "may be affected": it was looked at after the change.
        const { error: _error, ripple: _ripple, ...rest } = b

        return { ...rest, status, statusNote: note }
      }),
    },
  )
  await saveMap($)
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
  await changeMap($, cur =>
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
  await saveMap($)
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

const NO_LINES: LineCount = { added: 0, removed: 0 }

// A file's text for counting lines: null when there is no such file, and
// undefined when it cannot be told (unreadable, or too large to be worth it).
async function textOf($: EngineInterface, path: string): Promise<string | null | undefined> {
  try {
    const full = path.startsWith('/') ? path : `${await $.session.root()}/${path}`
    if (!(await $.fs.exists(full))) return null
    const text = await $.fs.read(full)

    return text.length > COUNT_MAX_CHARS ? undefined : text
  } catch {
    return undefined
  }
}

// An edit Claude just made: find the block that owns the file and log it.
async function noteEdit(
  $: EngineInterface,
  path: string,
  who: string,
  delta?: LineCount,
): Promise<void> {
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
    // What relies on this feature and was green may be affected by the change.
    const reach = new Set(dependentsOf(map, [owner]))
    await changeMap($, cur =>
      cur && {
        ...cur,
        blocks: cur.blocks.map(b => {
          if (b.id !== owner) {
            return reach.has(b.id) && b.status === 'working'
              ? { ...b, ripple: [...new Set([...(b.ripple ?? []), owner])] }
              : b
          }
          // What was said about the code before this edit no longer holds:
          // the flags have not run on it yet, and the summary of changes is old.
          const { changeNote: _note, ...rest } = b

          return {
            ...rest,
            files: isKnown ? b.files : [...b.files, file],
            changed: [...new Set([...(b.changed ?? []), file])].slice(-CHANGED_KEPT),
            ...(delta ? { lines: { ...b.lines, [file]: sumLines([b.lines?.[file] ?? NO_LINES, delta]) } } : {}),
            ...(b.flags ? { flags: b.flags.map(f => (f.state ? { ...f, stale: true } : f)) } : {}),
          }
        }),
      },
    )
    await update($, touchedAtom, list => (list.includes(owner) ? list : [...list, owner]))
    await saveMap($)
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

// ---- Git ---------------------------------------------------------------------
// In a git project, "changed since you last looked" is measured, not only
// noted as Claude edits: the project as it stood then is kept as a tree, and
// compared with the project as it stands now. That counts edits made by hand
// or by a script too, and counts a line rewritten three times once.

const TREE = /^[0-9a-f]{40,64}$/
// Different moments features were last looked at that are compared in one pass.
const BASES_MAX = 40
// A tree of every file git does not ignore, as it is on disk now. It is built
// in an index of its own: the project's index, its stash and its files are
// not touched.
const SNAPSHOT =
  'd=$(git rev-parse --git-dir) && { cp "$d/index" "$d/codeblocks.index" 2>/dev/null; ' +
  'GIT_INDEX_FILE="$d/codeblocks.index" git add -A . && GIT_INDEX_FILE="$d/codeblocks.index" git write-tree; }'
async function snapshot($: EngineInterface): Promise<string | undefined> {
  try {
    const ran = await $.process.run(['sh', '-c', SNAPSHOT], { cwd: await $.session.root(), timeoutMs: 60_000 })
    const tree = ran.exitCode === 0 ? ran.stdout.trim() : ''

    return TREE.test(tree) ? tree : undefined
  } catch {
    return undefined
  }
}

// Brings each block's changed files and line counts in step with git. A file
// that differs from the block's base is changed, with the lines the diff
// counts; one that no longer differs is not.
async function syncGit($: EngineInterface): Promise<void> {
  const map = await read($, mapAtom)
  if (!map) return
  const now = await snapshot($)
  if (now === undefined) return
  if (map.base === undefined) {
    // The first look: from here on, changes are measured.
    await writeChanges($, map, { ...map, base: now })

    return
  }
  const root = await $.session.root()
  const baseOf = (b: Block) => b.base ?? (map.base as string)
  const diffs = new Map<string, Map<string, LineCount> | null>()
  for (const base of [...new Set(map.blocks.map(baseOf))].slice(0, BASES_MAX)) {
    if (base === now) {
      diffs.set(base, new Map())
      continue
    }
    try {
      const ran = await $.process.run(
        ['git', 'diff', '--numstat', '--no-renames', '--relative', base, now, '--'],
        { cwd: root, timeoutMs: 30_000 },
      )
      // A base git no longer holds cannot be compared with.
      diffs.set(base, ran.exitCode === 0 ? parseNumstat(ran.stdout) : null)
    } catch {
      diffs.set(base, null)
    }
  }
  const fresh: { id: string; file: string }[] = []
  let isDifferent = false
  const blocks = map.blocks.map(b => {
    const diff = diffs.get(baseOf(b))
    if (diff === undefined) return b
    // Its base is gone: start again from now, and keep what was noted.
    if (diff === null) {
      isDifferent = true

      return { ...b, base: now }
    }
    const changed = b.files.filter(f => diff.has(f))
    const before = new Set(b.changed ?? [])
    const lines = Object.fromEntries(changed.map(f => [f, diff.get(f) as LineCount]))
    const isSame =
      changed.length === before.size &&
      changed.every(f => before.has(f) && b.lines?.[f]?.added === lines[f]?.added && b.lines?.[f]?.removed === lines[f]?.removed)
    if (isSame) return b
    isDifferent = true
    for (const file of changed) if (!before.has(file)) fresh.push({ id: b.id, file })
    const { changed: _changed, lines: _lines, ...rest } = b

    return changed.length > 0 ? { ...rest, changed: changed.slice(-CHANGED_KEPT), lines } : rest
  })
  if (!isDifferent) return
  // What changed outside Claude's edits counts like an edit: a green feature
  // needs a test again, and what relies on it may be affected.
  const hit = [...new Set(fresh.map(f => f.id))]
  const reach = new Set(dependentsOf(map, hit))
  const next: FeatureMap = {
    ...map,
    blocks: blocks.map(b =>
      reach.has(b.id) && b.status === 'working' && !hit.includes(b.id)
        ? { ...b, ripple: [...new Set([...(b.ripple ?? []), ...hit.filter(id => map.edges.some(e => e.from === b.id && e.to === id))])] }
        : b,
    ),
  }
  await writeChanges($, map, next)
  for (const id of hit) {
    const b = next.blocks.find(x => x.id === id)
    if (b?.status === 'working') {
      await setStatus($, id, 'untested', 'you', `changed since it was tested (${fresh.find(f => f.id === id)?.file})`)
    }
  }
  if (hit.length > 0) await update($, touchedAtom, list => [...new Set([...list, ...hit])])
}

// ---- Report ------------------------------------------------------------------

// Writes today's report to its file, if anything was logged today. The file
// is rewritten at the end of every turn, so the last one of a day is how the
// day ended.
async function writeReport($: EngineInterface): Promise<{ day: string; text: string } | null> {
  const map = await read($, mapAtom)
  if (!map) return null
  const day = dayOf(Date.now())
  const text = buildReport(map, await read($, logAtom), day)
  if (text === '') return null
  await saveText($, `${REPORTS_DIR}/${day}.md`, text)
  await $.store.set(`report-day:${await $.session.root()}`, day).catch(() => undefined)

  return { day, text }
}

// Shows a report in the pane: the given day's, or today's, or failing that
// the last one written.
async function openReport($: EngineInterface, wanted?: string): Promise<void> {
  const root = await $.session.root()
  const today = wanted === undefined ? await writeReport($) : null
  let shown = today
  if (!shown) {
    const day = wanted ?? (await $.store.get(`report-day:${root}`).catch(() => undefined))
    if (typeof day === 'string') {
      const text = await $.fs.read(`${root}/${REPORTS_DIR}/${day}.md`).catch(() => '')
      if (text !== '') shown = { day, text }
    }
  }
  if (!shown) {
    $.ui.toast('CodeBlocks: nothing to report yet. The report is written from what Claude does in this project.')

    return
  }
  const report = shown
  await update($, reportAtom, () => report)
  await update($, busyAtom, b => ({ ...b, reportDay: '' }))
  await $.store.set(`report-seen:${root}`, report.day).catch(() => undefined)
}

// One look over the whole project for what agents leave behind: files nothing
// imports, lines that say the work is unfinished, the same code twice. It
// reads every source file once and asks no model.
async function lookForLeftovers($: EngineInterface): Promise<void> {
  if ((await read($, busyAtom)).isLooking || !(await read($, mapAtom))) return
  await update($, busyAtom, b => ({ ...b, isLooking: true }))
  try {
    const sources = new Map<string, string>()
    const scan = await scanProject($, await $.session.root(), async () => undefined, sources)
    // An empty scan is a failed listing, not a clean project.
    if (scan.files.length === 0) return
    const map = await read($, mapAtom)
    if (!map) return
    const found = new Map(withLeftovers(map.blocks, scan.files, sources).map(b => [b.id, b]))
    // Only what the look found is written: the map may have moved on meanwhile.
    await editBlocks($, b => {
      const seen = found.get(b.id)
      if (!seen) return b
      const { unused: _unused, unfinished: _unfinished, copies: _copies, size: _size, ...rest } = b

      return {
        ...rest,
        ...(seen.size !== undefined ? { size: seen.size } : {}),
        ...(seen.unused ? { unused: seen.unused } : {}),
        ...(seen.unfinished ? { unfinished: seen.unfinished } : {}),
        ...(seen.copies ? { copies: seen.copies } : {}),
      }
    })
    await update($, busyAtom, b => ({ ...b, lookedAt: new Date().toISOString() }))
  } finally {
    await update($, busyAtom, b => ({ ...b, isLooking: false }))
  }
}

// "What changed here": the changes of a block and everything inside it, put
// into a few plain lines by the model and kept on the block until it changes
// again or is marked as seen.
async function explainChanges($: EngineInterface, blockId: string): Promise<void> {
  const map = await read($, mapAtom)
  const busy = await read($, busyAtom)
  if (!map || busy.explaining.includes(blockId)) return
  const idx = indexMap(map)
  const block = idx.byId.get(blockId)
  if (!block) return
  await update($, busyAtom, b => ({ ...b, explaining: [...b.explaining, blockId] }))
  try {
    const root = await $.session.root()
    const now = await snapshot($)
    const parts: string[] = []
    for (const b of idx.subtree(blockId).map(x => idx.byId.get(x)).filter((x): x is Block => x !== undefined)) {
      const files = (b.changed ?? []).slice(0, EXPLAIN_FILES)
      if (files.length === 0) continue
      const base = b.base ?? map.base
      let diff = ''
      if (now !== undefined && base !== undefined && base !== now) {
        try {
          const ran = await $.process.run(
            ['git', 'diff', '--no-renames', '--relative', '-U3', base, now, '--', ...files],
            { cwd: root, timeoutMs: 30_000 },
          )
          if (ran.exitCode === 0) diff = ran.stdout
        } catch {
          diff = ''
        }
      }
      if (diff.trim() !== '') {
        parts.push(diff)
        continue
      }
      // No diff to be had: the files as they are now.
      for (const file of files) {
        const text = await textOf($, file)
        if (typeof text === 'string') {
          parts.push(`File ${file}, as it is now (no diff available):\n${text.slice(0, EXPLAIN_FILE_CHARS)}`)
        }
      }
    }
    const changes = parts.join('\n\n').slice(0, EXPLAIN_MAX_CHARS)
    if (changes.trim() === '') {
      $.ui.toast('CodeBlocks: nothing to read. The changed files of this feature could not be opened.')

      return
    }
    const ask = (model: string) =>
      $.model.complete({
        model,
        system: EXPLAIN_RULES,
        prompt: explainPrompt(block, changes),
        maxTokens: 600,
        timeoutMs: 60_000,
      })
    let answer = await ask('sonnet')
    if (!answer.isAnswered) answer = await ask(await $.session.model())
    if (!answer.isAnswered || answer.text.trim() === '') {
      $.ui.toast('CodeBlocks: Claude could not be reached, so the changes were not summed up. Try again when you are online.')

      return
    }
    const note = { text: answer.text.trim().slice(0, 1500), at: new Date().toISOString() }
    await editBlocks($, b => (b.id === blockId ? { ...b, changeNote: note } : b))
  } finally {
    await update($, busyAtom, b => ({ ...b, explaining: b.explaining.filter(id => id !== blockId) }))
  }
}

// "Looked at": the block and everything inside it stop showing as new or changed.
async function markSeen($: EngineInterface, blockId: string): Promise<void> {
  const map = await read($, mapAtom)
  if (!map) return
  const inside = new Set(indexMap(map).subtree(blockId))
  // From now, its changes are measured from the project as it stands.
  const base = await snapshot($)
  await changeMap($, cur =>
    cur && {
      ...cur,
      blocks: cur.blocks.map(b => {
        if (!inside.has(b.id)) return b
        if (!b.isNew && !b.changed?.length && !b.lines && !b.changeNote && base === undefined) return b
        const { isNew: _new, changed: _changed, lines: _lines, changeNote: _note, ...rest } = b

        return base === undefined ? rest : { ...rest, base }
      }),
    },
  )
  await saveMap($)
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
    ...(b.lines ? { lines: Object.fromEntries(Object.entries(b.lines).filter(([f]) => now.has(f))) } : {}),
  }))
  // A file that appeared on disk is all new lines.
  const sizes = new Map<string, LineCount>()
  for (const file of added.slice(0, COUNT_MAX_FILES)) {
    const text = await textOf($, file)
    if (typeof text === 'string') sizes.set(file, lineDelta(null, text))
  }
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
            ...(sizes.has(file) ? { lines: { ...b.lines, [file]: sizes.get(file) as LineCount } } : {}),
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
  await writeChanges($, map, next)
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
  // Every part of it has its flags already: they are run, and no agent is sent.
  const parts = indexMap(map).subtree(blockId).filter(id => (map.blocks.find(b => b.id === id)?.files.length ?? 0) > 0)
  if (parts.length > 0 && flaggedIn(map, parts).length === parts.length) {
    await update($, testsAtom, t => ({ ...t, queue: t.queue.filter(q => q !== blockId) }))
    await addLog($, blockId, { at: new Date().toISOString(), kind: 'note', by: 'you', text: 'Ran its flags' })
    await runFlags($, parts, true)
    // What came out green was tested as it stands: nothing is "changed since" any more.
    const after = await read($, mapAtom)
    for (const id of parts) {
      if (after?.blocks.find(b => b.id === id)?.status === 'working') await markSeen($, id)
    }

    return
  }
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
    // What was already known about a block's health survives a re-map, and so
    // does what changed since someone last looked: it follows each file to
    // the block that holds it now.
    const was = (await read($, mapAtom))?.blocks ?? []
    const before = new Map(was.map(b => [b.id, b]))
    const wasChanged = new Set(was.flatMap(b => b.changed ?? []))
    const wasLines = new Map(was.flatMap(b => Object.entries(b.lines ?? {})))
    const map: FeatureMap = {
      ...fresh,
      blocks: fresh.blocks.map(b => {
        const old = before.get(b.id)
        const changed = b.files.filter(f => wasChanged.has(f)).slice(-CHANGED_KEPT)
        const lines = Object.fromEntries(b.files.flatMap(f => (wasLines.has(f) ? [[f, wasLines.get(f) as LineCount]] : [])))
        const kept: Block = {
          ...b,
          ...(changed.length > 0 ? { changed } : {}),
          ...(Object.keys(lines).length > 0 ? { lines } : {}),
        }

        if (!old) return before.size > 0 ? { ...kept, isNew: true } : kept

        return old.status ? { ...kept, status: old.status, statusNote: old.statusNote } : kept
      }),
    }
    await changeMap($, () => map)
    await saveMap($)
    await update($, navAtom, () => HOME)
    await update($, jobAtom, () => IDLE)
    $.ui.toast(`Feature map ready: ${plural(map.blocks.length, 'block')}`)
    void lookForLeftovers($).catch(() => undefined)
  } catch (err) {
    const note = err instanceof Error ? err.message : 'Mapping failed.'
    await update($, jobAtom, () => ({ phase: 'error' as const, note }))
  }
}

// ---- Running the flags --------------------------------------------------------
// A feature that was tested keeps the command that showed it works. After a
// turn that changed it, or something it relies on, the plugin runs that
// command again by itself: no agent, no model call, a few seconds.

// A command runs by itself only when this person allowed it on this machine.
// The list is kept outside the project, so a map that arrives with a
// repository cannot make its commands run.
const trustKey = (root: string, command: string) => `${root}\n${command}`
async function loadTrusted($: EngineInterface): Promise<void> {
  const kept = await $.store.get('trusted').catch(() => undefined)
  let list: unknown = []
  try {
    list = typeof kept === 'string' ? JSON.parse(kept) : []
  } catch {
    list = []
  }
  const clean = Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []
  await update($, trustedAtom, () => clean)
}
async function setTrust($: EngineInterface, command: string, isOn: boolean): Promise<void> {
  const key = trustKey(await $.session.root(), command)
  await update($, trustedAtom, list => (isOn ? [...new Set([...list, key])] : list.filter(k => k !== key)))
  await $.store.set('trusted', JSON.stringify(await read($, trustedAtom))).catch(() => undefined)
}
const trust = ($: EngineInterface, command: string) => setTrust($, command, true)

// Which parts of a feature's details are open ('all' for every one). Kept
// from one session to the next: what a person looks at, they look at again.
async function setSections($: EngineInterface, list: string[]): Promise<void> {
  await update($, openSectionsAtom, () => list)
  await $.store.set('sections', JSON.stringify(list)).catch(() => undefined)
}
async function loadSections($: EngineInterface): Promise<void> {
  const kept = await $.store.get('sections').catch(() => undefined)
  let list: unknown = []
  try {
    list = typeof kept === 'string' ? JSON.parse(kept) : []
  } catch {
    list = []
  }
  await update($, openSectionsAtom, () => (Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []))
}

// Runs the flags of each of these blocks, with the command saved for them
// (one run for blocks that share a command), and colours each block from what
// its flags reported. `isAsked`: a person pressed the button, so the command
// runs whether or not it is on the list. No model is asked.
async function runFlags($: EngineInterface, ids: string[], isAsked = false): Promise<void> {
  const map = await read($, mapAtom)
  if (!map) return
  const root = await $.session.root()
  const trusted = await read($, trustedAtom)
  const inFlight = await read($, quickAtom)
  const wanted = new Set(ids)
  const todo = map.blocks.filter(
    b =>
      wanted.has(b.id) &&
      b.proof !== undefined &&
      (isAsked || trusted.includes(trustKey(root, b.proof.command))) &&
      inFlight[b.id]?.state !== 'running',
  )
  if (todo.length === 0) return
  const byCommand = new Map<string, Block[]>()
  for (const b of todo) {
    const command = (b.proof as { command: string }).command
    byCommand.set(command, [...(byCommand.get(command) ?? []), b])
  }
  const mark = (blocks: Block[], q: Omit<Quick, 'at'>) =>
    update($, quickAtom, all => ({
      ...all,
      ...Object.fromEntries(blocks.map(b => [b.id, { ...q, at: Date.now() }])),
    }))
  for (const [command, blocks] of byCommand) await mark(blocks, { state: 'running', command })

  // The commands run side by side; what each found is written one at a time.
  // Two results written at once would each start from the same map, and the
  // second would undo the first.
  let writing: Promise<unknown> = Promise.resolve()
  const inTurn = (write: () => Promise<void>): Promise<void> => {
    const mine = writing.then(write, write)
    writing = mine.catch(() => undefined)

    return mine
  }
  const runOne = async (command: string): Promise<void> => {
    const blocks = byCommand.get(command) ?? []
    const startedAt = new Date().toISOString()
    let ran: { exitCode: number | null; stdout: string; stderr: string } | undefined
    try {
      ran = await $.process.run(['sh', '-c', command], { cwd: root, timeoutMs: QUICK_TIMEOUT_MS })
    } catch {
      ran = undefined
    }

    return inTurn(() => record(command, blocks, startedAt, ran))
  }
  const record = async (
    command: string,
    blocks: Block[],
    startedAt: string,
    ran: { exitCode: number | null; stdout: string; stderr: string } | undefined,
  ): Promise<void> => {
    // Not started, not found, not allowed to run, or cut off: no verdict.
    if (!ran || typeof ran.exitCode !== 'number' || ran.exitCode === 126 || ran.exitCode === 127) {
      await mark(blocks, { state: 'unrun', command, note: 'The command could not be run, or did not finish in time.' })

      return
    }
    const output = `${ran.stdout}\n${ran.stderr}`
    const exitCode = ran.exitCode
    const isClean = exitCode === 0 && !STILL_FAILING.test(output)
    // The flags as they stand now: a run may have been asked for right after they were placed.
    const fresh = await read($, mapAtom)
    const standing = blocks.map(b => fresh?.blocks.find(x => x.id === b.id) ?? b)
    const results = readFlagRun(output, exitCode, standing.flatMap(b => b.flags ?? []))
    const reported = new Map<string, Flag[]>()
    let at = 0
    for (const b of standing) {
      const mine = b.flags ?? []
      reported.set(
        b.id,
        mine.map((f, i): Flag => {
          const { state: _state, got: _got, stale: _stale, ...rest } = f
          const r = results[at + i]

          return r?.state ? { ...rest, state: r.state, ...(r.got ? { got: r.got } : {}) } : rest
        }),
      )
      at += mine.length
    }
    await editBlocks($, b => (reported.has(b.id) && b.flags ? { ...b, flags: reported.get(b.id) as Flag[] } : b))

    // Each block is coloured by its own flags. A block whose flags all said
    // "passed" is green even when the command failed in another feature.
    const unsettled: Block[] = []
    let hasPinned = false
    for (const b of standing) {
      const flags = reported.get(b.id) ?? []
      const tally = flagsTally(flags)
      if (tally.failed > 0) {
        hasPinned = true
        const names = flags.filter(f => f.state === 'failed').map(f => f.name)
        await setStatus(
          $,
          b.id,
          'broken',
          'claude',
          `${tally.failed} of ${plural(tally.total, 'flag')} failed: ${cut(names.join(', '), 120)}`,
          true,
        )
        await mark([b], { state: 'failed', command })
      } else if (tally.total > 0 && tally.passed === tally.total) {
        await setStatus($, b.id, 'working', 'claude', `all ${plural(tally.total, 'flag')} passed`, true)
        await mark([b], { state: 'passed', command })
      } else if (isClean) {
        // The command passed, and still nothing shows this block works.
        const why =
          tally.total === 0
            ? 'its command passed, but it has no flags yet'
            : `${tally.passed} of ${plural(tally.total, 'flag')} reported: the rest were not in the output of the command`
        if (b.status !== 'untested' || b.error || b.statusNote !== why) await setStatus($, b.id, 'untested', 'claude', why, true)
        await mark([b], { state: 'passed', command })
      } else {
        unsettled.push(b)
      }
    }
    if (unsettled.length === 0) return
    // It failed, and no flag said where. The errors it printed say which
    // features: those go to Broken with the error on them. A feature it named
    // nothing in is broken only if the command is its alone.
    if (!hasPinned) {
      await catchFaults($, output, { from: 'command', command: sameCommand(command), hasFailed: true }).catch(() => [])
    }
    const now = await read($, mapAtom)
    for (const b of unsettled) {
      const cur = now?.blocks.find(x => x.id === b.id)
      if (cur?.error && cur.error.at >= startedAt) continue
      if (blocks.length === 1) {
        await setStatus($, b.id, 'broken', 'claude', `its flags could not finish (exit code ${exitCode}): ${cut(command, 100)}`, true)
      } else if (cur?.status === 'working') {
        await setStatus($, b.id, 'untested', 'claude', `its flags did not report: the command failed in another feature`, true)
      }
    }
    await mark(unsettled, { state: 'failed', command })
  }
  const commands = [...byCommand.keys()]
  let at = 0
  const worker = async (): Promise<void> => {
    while (at < commands.length) {
      const command = commands[at++] as string
      await runOne(command).catch(() =>
        inTurn(() => mark(byCommand.get(command) ?? [], { state: 'unrun', command }).then(() => undefined)),
      )
    }
  }
  await Promise.all(Array.from({ length: Math.min(QUICK_AT_ONCE, commands.length) }, worker))
}

// The end of a turn: the flags of what the turn edited are run again straight
// away, so the colours are true when you look. Only the features that were
// touched: what relies on them is tagged "may be affected", and a wave
// reaches everything. `also`: blocks whose flags run whether or not the turn
// touched them.
async function recheckTouched($: EngineInterface, also: string[] = []): Promise<void> {
  const touched = await read($, touchedAtom)
  if (touched.length > 0) await update($, touchedAtom, () => [])
  const asked = new Set(also)
  // One after the other: two runs writing their results at once would each
  // start from the same map.
  await runFlags($, touched.filter(id => !asked.has(id)))
  await runFlags($, also, true)
}

// ---- The wave ----------------------------------------------------------------

// What the slot beside a feature offers: a test for what is untested, a fix
// for what failed, a retest for what may be affected.
type SlotKind = 'test' | 'fix' | 'retest' | ''
const slotKind = (idx: Index, id: string): SlotKind => {
  const inside = idx.subtree(id).map(x => idx.byId.get(x)).filter((b): b is Block => b !== undefined)
  const status = statusOf(idx, idx.subtree(id))
  if (status === 'untested') return 'test'
  if (status === 'broken' && inside.some(b => b.error || (b.flags ?? []).some(f => flagWord(f) === 'failed'))) return 'fix'

  return inside.some(b => (b.ripple?.length ?? 0) > 0) ? 'retest' : ''
}
// "may be affected by Cart": the changed features a block, or anything inside it, relies on.
const rippleLine = (idx: Index, id: string): string => {
  const from = [...new Set(idx.subtree(id).flatMap(x => idx.byId.get(x)?.ripple ?? []))].map(
    x => idx.byId.get(x)?.name ?? x,
  )

  return from.length === 0 ? '' : `may be affected by ${from[0]}${from.length > 1 ? ` and ${from.length - 1} more` : ''}`
}


// The blocks of a feature whose flags can be run: they have flags that name a
// test, and a command.
const flaggedIn = (map: FeatureMap, ids: string[]): string[] => {
  const inside = new Set(ids)

  return map.blocks
    .filter(b => inside.has(b.id) && b.proof !== undefined && flagsTally(b.flags ?? []).total > 0)
    .map(b => b.id)
}

// Sends a wave down the pane: it reaches each feature in the order the pane
// lists them, runs the flags of the ones that have flags, and passes over the
// rest. Features stay where they are while it travels, so their colours are
// seen changing behind it. No model is asked.
async function sendWave($: EngineInterface): Promise<void> {
  const map = await read($, mapAtom)
  if (!map || (await read($, waveAtom)) !== null) return
  const idx = indexMap(map)
  const layout = paneLayout(map, idx)
  const order = layout.map(f => f.id)
  const flagged = (id: string) => flaggedIn(map, idx.subtree(id))
  if (!order.some(id => flagged(id).length > 0)) {
    $.ui.toast('No feature has flags yet. Test a feature to place them.')

    return
  }
  await update($, waveAtom, () => ({
    order,
    at: 0,
    groups: Object.fromEntries(layout.map(f => [f.id, f.group])),
    held: Object.fromEntries(map.blocks.map(b => [b.id, { slot: slotKind(idx, b.id), ripple: rippleLine(idx, b.id) }])),
    faults: map.blocks.filter(b => b.error).length,
  }))
  const reached: string[] = []
  try {
    for (let i = 0; i < order.length; i++) {
      // Stopped from the pane: what has run keeps its result.
      if ((await read($, waveAtom)) === null) break
      await update($, waveAtom, w => w && { ...w, at: i })
      const ids = flagged(order[i] as string)
      const began = Date.now()
      if (ids.length > 0) {
        await runFlags($, ids, true)
        reached.push(order[i] as string)
      }
      const left = (ids.length > 0 ? WAVE_DWELL_MS : WAVE_PASS_MS) - (Date.now() - began)
      if (left > 0) await $.clock.sleep(left).catch(() => undefined)
    }
  } finally {
    await update($, waveAtom, () => null)
  }
  const after = await read($, mapAtom)
  if (!after) return
  const now = indexMap(after)
  const ran = reached.map(id => statusOf(now, now.subtree(id)))
  const green = ran.filter(s => s === 'working').length
  const red = ran.filter(s => s === 'broken').length
  const rest = order.length - reached.length
  $.ui.toast(
    `Wave done: ${plural(green, 'feature')} green${red > 0 ? `, ${red} broken` : ''}${ran.length - green - red > 0 ? `, ${ran.length - green - red} not settled` : ''}${rest > 0 ? `, ${rest} with no flags` : ''}.`,
  )
}

// ---- The fix loop --------------------------------------------------------------

// What is wrong in a block and everything inside it: errors caught, flags that failed.
async function failingIn($: EngineInterface, blockId: string): Promise<FixItem[]> {
  const map = await read($, mapAtom)
  if (!map) return []
  const idx = indexMap(map)

  return idx.subtree(blockId).flatMap((x): FixItem[] => {
    const b = idx.byId.get(x)
    if (!b) return []
    const failed = (b.flags ?? []).filter(f => flagWord(f) === 'failed')
    if (!b.error && failed.length === 0) return []

    return [
      {
        block: b,
        ...(b.error ? { fault: b.error } : {}),
        ...(failed.length > 0 ? { flags: failed, ...(b.proof ? { command: b.proof.command } : {}) } : {}),
      },
    ]
  })
}

// Ends the loop: Claude's focus goes back to where it was.
async function endFix($: EngineInterface, said?: string): Promise<void> {
  const fixing = await read($, fixingAtom)
  if (!fixing) return
  await update($, fixingAtom, () => null)
  await setFocus($, fixing.focusBefore).catch(() => undefined)
  if (said === undefined) return
  $.ui.toast(said)
  await addLog($, fixing.block, { at: new Date().toISOString(), kind: 'note', by: 'claude', text: said })
}

// "Have Claude fix it": Claude is focused on the feature and asked to fix what
// failed. When its turn ends the flags run again, and it is asked again while
// any still fails, up to FIX_TRIES.
async function startFix($: EngineInterface, blockId: string): Promise<void> {
  const items = await failingIn($, blockId)
  if (items.length === 0) return
  await endFix($)
  const focusBefore = await read($, focusAtom)
  await update($, fixingAtom, () => ({ block: blockId, tries: 1, focusBefore }))
  await setFocus($, blockId).catch(() => undefined)
  await $.prompt.submit({ text: fixBrief(items, { n: 1, of: FIX_TRIES }) })
}

// A turn ended while a feature is being fixed, and its flags have run again.
async function continueFix($: EngineInterface, wasStopped: boolean): Promise<void> {
  const fixing = await read($, fixingAtom)
  if (!fixing) return
  const map = await read($, mapAtom)
  const idx = map ? indexMap(map) : null
  const block = idx?.byId.get(fixing.block)
  if (!idx || !block) return endFix($)
  // You stopped the turn: the loop stops with it.
  if (wasStopped) return endFix($, `${block.name}: the fix was stopped. It stays under Broken.`)
  const status = statusOf(idx, idx.subtree(fixing.block))
  if (status === 'working') {
    return endFix($, `${block.name}: every flag passes${fixing.tries > 1 ? ` after ${fixing.tries} tries` : ''}.`)
  }
  if (status !== 'broken') {
    return endFix($, `${block.name}: the error is gone. It needs a test before it is green.`)
  }
  if (fixing.tries >= FIX_TRIES) {
    return endFix($, `${block.name}: still failing after ${FIX_TRIES} tries. Stopped; it stays under Broken.`)
  }
  const items = await failingIn($, fixing.block)
  if (items.length === 0) return endFix($)
  await update($, fixingAtom, f => f && { ...f, tries: f.tries + 1 })
  await $.prompt.submit({ text: fixBrief(items, { n: fixing.tries + 1, of: FIX_TRIES }) })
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
        'Call it when you finish or test work on a feature. A feature is "working" only when its ' +
        'checkflags pass: unit tests placed at its moving parts, recorded with "flags" and "command". ' +
        'CodeBlocks runs them itself and sets the colour, so you cannot mark a feature working by hand. ' +
        'Set status "broken" when it fails, "untested" when it is built but not verified. ' +
        'Always give a one-line note saying what you did: the note ' +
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
                flags: {
                  type: 'array',
                  description: 'Sets the checkflags of this block: one unit test at each moving part of it. Give "command" with them.',
                  items: {
                    type: 'object',
                    required: ['name', 'checks', 'expects', 'file', 'test'],
                    properties: {
                      name: { type: 'string', description: 'A few words naming the moving part' },
                      checks: { type: 'string', description: 'What it checks, in one plain sentence' },
                      expects: { type: 'string', description: 'The expected behaviour, in one plain sentence' },
                      file: { type: 'string', description: 'The test file, from the project root' },
                      test: { type: 'string', description: 'The name of the test, exactly as the runner prints it' },
                    },
                  },
                },
                command: {
                  type: 'string',
                  description: 'One shell command, run from the project root, that runs the flags of this block, prints the name of every test that fails, and exits 0 only when all pass. CodeBlocks runs it now, and again by itself after later changes.',
                },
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
    await update($, quickAtom, () => NO_QUICK)
    await update($, waveAtom, () => null)
    await loadTrusted($)
    await loadSections($)
    const map = await loadMap($)
    await changeMap($, () => map)
    // What is on disk now is known: only a later change by someone else is read back.
    lastMapText = await $.session
      .root()
      .then(root => $.fs.read(`${root}/${MAP_FILE}`))
      .catch(() => '')
    await update($, logAtom, await loadLog($).then(log => () => log))
    const focused = await loadFocus($)
    await update($, focusAtom, () => focused)
    const notes = await loadNotes($, map)
    await update($, notesAtom, () => notes)
    await update($, briefedAtom, () => [])
    await clearActivity($, MAIN_LOOP)
    if (map) void $.ui.open({ id: PANE, title: TITLE })
    // Files added or removed while no session was open show up now.
    void syncFiles($, true)
      .catch(() => undefined)
      .then(() => syncGit($))
      .catch(() => undefined)
      // A map that was never looked over for leftovers is looked over once.
      .then(async () => {
        const cur = await read($, mapAtom)
        if (cur && cur.blocks.every(b => b.size === undefined)) await lookForLeftovers($)
      })
      .catch(() => undefined)
    void checkRelease($)
    // An earlier day's report that was never opened is offered, once.
    void (async () => {
      const root = await $.session.root()
      const day = await $.store.get(`report-day:${root}`)
      const seen = await $.store.get(`report-seen:${root}`)
      const isWaiting = typeof day === 'string' && day < dayOf(Date.now()) && day !== seen
      await update($, busyAtom, b => ({ ...b, reportDay: isWaiting ? (day as string) : '' }))
    })().catch(() => undefined)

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
        await reloadMap($)
        const logOnDisk = await loadLog($)
        await update($, logAtom, () => logOnDisk)
      } catch {
        // A file caught mid-write is read again on the next tick.
      }
    })

    return next(e)
  })

  on('command.run', { command: COMMAND }, async ($, e) => {
    await reloadMap($)
    const saved = await read($, mapAtom)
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
    if (/^report\b/i.test(e.args.trim())) {
      await openReport($)
      await $.ui.open({ id: PANE, title: TITLE })

      return { text: 'The report is open in the CodeBlocks pane.', isTextDisplayOnly: true }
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
    // You wrote something of your own while a feature was being fixed: the
    // loop is yours now, and asks nothing more by itself.
    if (text !== '' && e.isMeta !== true && !FIX_PROMPT.test(text) && (await read($, fixingAtom)) !== null) {
      await endFix($).catch(() => undefined)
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
    // The file as it stands before an edit, to count the lines the edit changes.
    const isEdit = EDIT_TOOLS.has(e.tool) && typeof path === 'string'
    const textBefore = isEdit ? await textOf($, path as string) : undefined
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
    if (EDIT_TOOLS.has(e.tool)) {
      const textAfter = textBefore === undefined ? undefined : await textOf($, path)
      const delta = typeof textAfter === 'string' && textBefore !== undefined ? lineDelta(textBefore, textAfter) : undefined
      void noteEdit($, path, who, delta).catch(() => undefined)
    }
    // The first file Claude opens in a feature brings that feature's notes.
    const handed = await arrive($, path, who).catch(() => null)

    return handed ? { ...ran, context: [...(ran.context ?? []), handed] } : ran
  })


  // A turn is over: that loop is no longer cooking anything.
  on('turn.complete', async ($, e, next) => {
    await clearActivity($, e.agentId ?? MAIN_LOOP).catch(() => undefined)
    // Whatever the turn created or deleted is on the map before you look, and
    // what it changed is checked again with the commands that proved it.
    if (e.agentId === undefined) {
      void syncFiles($)
        .catch(() => undefined)
        .then(() => syncGit($))
        .catch(() => undefined)
        .then(async () => {
          // A turn that changed code is followed by the flags of what it
          // changed, and by a look for what it left behind.
          const hasChanged = (await read($, touchedAtom)).length > 0
          // A feature being fixed has its flags run whether or not the turn touched it.
          const fixing = await read($, fixingAtom)
          const mapNow = await read($, mapAtom)
          const fixed = fixing && mapNow ? flaggedIn(mapNow, indexMap(mapNow).subtree(fixing.block)) : []
          await recheckTouched($, fixed).catch(() => undefined)
          if (fixing) await continueFix($, (e as { isAborted?: boolean }).isAborted === true).catch(() => undefined)
          if (hasChanged) await lookForLeftovers($).catch(() => undefined)
          await writeReport($)
        })
        .catch(() => undefined)
    }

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
    const toRun: string[] = []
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
      // Flags placed on the block: each a unit test, named so its result can be found.
      const said = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '')
      const given: Flag[] = (Array.isArray(raw.flags) ? (raw.flags as Record<string, unknown>[]) : [])
        .filter(f => typeof f === 'object' && f !== null)
        .map(f => {
          const file = said(f.file, 200).replace(/^\.\//, '')
          const test = said(f.test, 200)
          const checks = said(f.checks, FLAG_TEXT_CHARS)

          return {
            name: said(f.name, FLAG_NAME_CHARS) || cut(checks || test, FLAG_NAME_CHARS),
            checks,
            expects: said(f.expects, FLAG_TEXT_CHARS),
            ...(file ? { file } : {}),
            ...(test ? { test } : {}),
          }
        })
        .filter(f => f.name !== '')
        .slice(0, FLAGS_MAX)
      if (given.length > 0) {
        const owned = new Set(map.blocks.flatMap(b => b.files))
        // A test file no feature holds yet belongs to the feature it flags.
        const mine = [...new Set(given.map(f => f.file).filter((f): f is string => f !== undefined && !owned.has(f)))]
        await editBlocks($, b =>
          b.id === block.id
            ? {
                ...b,
                files: [...b.files, ...mine.filter(f => !b.files.includes(f))],
                // A flag whose test did not change keeps what it last reported.
                flags: given.map(f => {
                  const was = b.flags?.find(o => o.test === f.test && o.file === f.file && isProven(o))

                  return was ? { ...f, ...(was.state ? { state: was.state } : {}), ...(was.got ? { got: was.got } : {}), ...(was.stale ? { stale: true } : {}) } : f
                }),
              }
            : b,
        )
        await addLog($, block.id, { at: new Date().toISOString(), kind: 'check', by: 'claude', text: `Flags placed: ${given.length}${note ? ` · ${note}` : ''}` })
        lines.push(`${block.name}: ${plural(given.length, 'flag')} placed.`)
      }
      // The command that runs them is kept, to run again without an agent.
      const command = typeof raw.command === 'string' ? raw.command.trim() : ''
      if (command !== '' && !command.includes('\n') && command.length <= PROOF_MAX_CHARS) {
        await editBlocks($, b => (b.id === block.id ? { ...b, proof: { command, at: new Date().toISOString() } } : b))
        // It was just run here, by an agent this person allowed: it may run again.
        await trust($, command)
      }
      const standing = (await read($, mapAtom))?.blocks.find(b => b.id === block.id)
      const provable = flagsTally(standing?.flags ?? []).total > 0 && standing?.proof !== undefined
      const recorded = () =>
        update($, testsAtom, t =>
          runOf(t, caller)
            ? { ...t, running: t.running.map(r => (r.agentId === caller ? { ...r, isRecorded: true } : r)) }
            : t,
        )
      if (provable && (given.length > 0 || raw.status === 'working')) {
        // Its colour comes from its flags, run here and now.
        toRun.push(block.id)
        await recorded()
      } else if (isStatus(raw.status)) {
        // No flags, no green: nobody's word makes a feature working.
        const isRefused = raw.status === 'working'
        const status: Status = isRefused ? 'untested' : raw.status
        await recorded()
        await setStatus($, block.id, status, 'claude', (isRefused ? `no flags yet${note ? `: ${note}` : ''}` : note) || undefined)
        // A test checks the block as it stands: nothing is "changed since" any more.
        if (isTester) await markSeen($, block.id)
        lines.push(
          isRefused
            ? `${block.name}: not marked working. A feature is working only when its flags pass, and it has none that name a test and a command. Place them with "flags" and "command"; CodeBlocks runs them and colours it.`
            : `${block.name}: marked ${STATUS_WORD[status]}.`,
        )
      } else if (given.length > 0) {
        lines.push(`${block.name}: the flags cannot run yet: ${standing?.proof === undefined ? 'give "command", the one command that runs them' : 'none of them names a test ("file" and "test")'}.`)
      } else if (note !== '') {
        await addLog($, block.id, { at: new Date().toISOString(), kind: 'note', by: 'claude', text: note })
        lines.push(`${block.name}: note logged.`)
      }
    }
    if (toRun.length > 0) {
      await runFlags($, toRun, true)
      const after = await read($, mapAtom)
      const ran = await read($, quickAtom)
      for (const id of toRun) {
        const b = after?.blocks.find(x => x.id === id)
        if (!b) continue
        if (ran[id]?.state === 'unrun') {
          lines.push(`${b.name}: its flags did not run: ${ran[id]?.note ?? 'the command could not be run'}`)
          continue
        }
        const tally = flagsTally(b.flags ?? [])
        lines.push(`${b.name}: ${tally.passed} of ${plural(tally.total, 'flag')} passed. It is ${STATUS_WORD[b.status ?? 'untested']}.`)
        for (const f of b.flags ?? []) {
          const word = flagWord(f)
          if (word !== 'passed') lines.push(`  ${FLAG_MARK[word]} ${f.name}: ${word}${f.got ? ` (got: ${f.got})` : ''}`)
        }
        if (isTester && b.status === 'working') await markSeen($, id)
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
    const quick = await read($, quickAtom)
    const trusted = await read($, trustedAtom)
    const busy = await read($, busyAtom)
    const fixing = await read($, fixingAtom)
    const wave = await read($, waveAtom)
    const openFlag = await read($, openFlagAtom)
    const root = await $.session.root().catch(() => '')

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
    // The report takes the pane's place until it is closed.
    const report = await read($, reportAtom)
    if (report) {
      return (
        <Box flexDirection="column" gap="md" padding="md">
          <Box flexDirection="row" justifyContent="space-between" alignItems="center" flexWrap="wrap" gap="sm">
            <Text weight="semibold">Report · {dayLabel(report.day)}</Text>
            <Box flexDirection="row" gap="sm">
              <Button
                key="copy-report"
                onPress={async () => {
                  await $.ui.copy({ text: report.text })
                  $.ui.toast('Report copied')
                }}
              >
                Copy
              </Button>
              <Button key="close-report" variant="primary" onPress={() => update($, reportAtom, () => null)}>
                Back to the map
              </Button>
            </Box>
          </Box>
          <Markdown text={report.text} />
          <Text dimColor size="caption">
            Saved as {REPORTS_DIR}/{report.day}.md, and written again at the end of every turn that day.
          </Text>
        </Box>
      )
    }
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
    const isFresh = (id: string) => isNewHere(id) || changedIn(id).length > 0
    // What the last look over the project found in a block and everything inside it.
    const inside = (id: string) =>
      idx.subtree(id).map(x => idx.byId.get(x)).filter((b): b is Block => b !== undefined)
    const leftoversIn = (id: string) => ({
      unused: inside(id).flatMap(b => b.unused ?? []),
      unfinished: inside(id).flatMap(b => b.unfinished ?? []),
      copies: inside(id).flatMap(b => b.copies ?? []),
    })
    const growthIn = (id: string) =>
      isNewHere(id) ? null : growthOf(inside(id).reduce((sum, b) => sum + (b.size ?? 0), 0), linesIn(id))
    // One line for the button: how it grew, and what is left lying in it.
    const leftoversSaid = (id: string) => {
      const found = leftoversIn(id)
      const grew = growthIn(id)

      return [
        grew ? `grew ${grew.percent}%` : '',
        found.unused.length > 0 ? `${found.unused.length} unused` : '',
        found.unfinished.length > 0 ? `${found.unfinished.length} unfinished` : '',
        found.copies.length > 0 ? `${found.copies.length} copied` : '',
      ].filter(Boolean).join(' · ')
    }
    // The flags of a block and everything inside it, as one count.
    const flagsIn = (id: string) =>
      flagsTally(idx.subtree(id).flatMap(x => idx.byId.get(x)?.flags ?? []))
    const failedFlagsIn = (id: string) =>
      idx.subtree(id).flatMap(x => (idx.byId.get(x)?.flags ?? []).filter(f => flagWord(f) === 'failed'))
    // The wave shows as snow falling behind the whole pane. It is drawn first,
    // so everything else is painted over it, and it is one drawing that moves
    // by itself: the pane is not drawn again to move it. A surface with no
    // vector drawing (the terminal) shows the wave in words only.
    const Svg = ($.ui.resolve(e) as { Svg?: (props: { source: string; alt: string }) => ReturnType<typeof Box> }).Svg
    const snow = () =>
      Svg ? (
        <Box key="snow" position="absolute" top={0} bottom={0} left={0} right={0} overflow="hidden">
          <Svg source={SNOW} alt="Snow falling behind the pane while the wave runs" />
        </Box>
      ) : null
    const waveAt = wave ? (wave.order[wave.at] ?? null) : null
    // The changed features a block (or anything inside it) relies on, by name.
    const rippleIn = (id: string) => [
      ...new Set(idx.subtree(id).flatMap(x => idx.byId.get(x)?.ripple ?? [])),
    ].map(x => idx.byId.get(x)?.name ?? x)
    // While a wave runs the line stays as it was, so no button changes height.
    const rippleSaid = (id: string) => wave?.held[id]?.ripple ?? rippleLine(idx, id)
    // Lines added and removed in a block and everything inside it, and per file.
    const linesOfFile = (id: string) =>
      new Map(idx.subtree(id).flatMap(x => Object.entries(idx.byId.get(x)?.lines ?? {})))
    const linesIn = (id: string) => sumLines([...linesOfFile(id).values()])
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
    // The lines above the features hold still while a wave runs, like the features.
    const faultCount = wave ? wave.faults : map.blocks.filter(b => b.error).length
    // The slot to the right of a feature's button: its test in flight (with a
    // way to stop it), Claude at work, its place in line, or the button that
    // starts a test.
    const live = (feature: MapNode) => {
      // Its saved command is being run again, by the plugin itself.
      const checking = idx.subtree(feature.id).map(x => quick[x]).find(q => q?.state === 'running')
      // One line, where the button was: nothing under it is pushed down. A
      // wave says where it is in the line at the top, and changes nothing here.
      if (checking && !wave) {
        return (
          <Box flexDirection="row" width={LIVE_WIDTH}>
            <Progress label="Running its flags" />
          </Box>
        )
      }
      // Claude is kept on it until its flags pass.
      if (fixing && isWithin(fixing.block, feature.id)) {
        return (
          <Box flexDirection="column" gap="sm" width={LIVE_WIDTH}>
            <Progress label={`Fixing · try ${fixing.tries} of ${FIX_TRIES}`} />
            <Text dimColor size="caption" maxLines={LIVE_LINES}>
              Its flags run again when Claude finishes.
            </Text>
            <Box flexDirection="row">
              <Button key={`stop-fix:${feature.id}`} onPress={() => endFix($, `${feature.block.name}: the fix was stopped.`)}>
                Stop
              </Button>
            </Box>
          </Box>
        )
      }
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
      // What to do next with it: test what is untested, fix what failed. While
      // a wave runs it stays what it was, so the pane holds still.
      const kind = wave ? ((wave.held[feature.id]?.slot ?? '') as SlotKind) : slotKind(idx, feature.id)
      const test =
        kind === 'test' ? (
          <Box flexDirection="row">
            <Button key={`test:${feature.id}`} onPress={() => void startTest($, feature.id)}>
              Test this feature
            </Button>
          </Box>
        ) : kind === 'fix' ? (
          <Box flexDirection="row">
            <Button key={`fix:${feature.id}`} onPress={() => startFix($, feature.id)}>
              Have Claude fix it
            </Button>
          </Box>
        ) : kind === 'retest' ? (
          <Box flexDirection="row">
            <Button key={`retest:${feature.id}`} onPress={() => void startTest($, feature.id)}>
              Retest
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
    // While a wave travels, a feature stays in the group it was in: only its colour changes.
    const groupOf = (f: MapNode) => (wave?.groups[f.id] as PaneGroup | undefined) ?? paneGroup(f.status, isFresh(f.id))
    const affected = features.filter(f => rippleSaid(f.id) !== '' && !isLinedUp(f.id))
    const leftoverTotal = [
      plural(map.blocks.reduce((n, b) => n + (b.unused?.length ?? 0), 0), 'unused file'),
      plural(map.blocks.reduce((n, b) => n + (b.unfinished?.length ?? 0), 0), 'unfinished line'),
      // A copy sits on both of its blocks: counted once.
      plural(
        new Set(map.blocks.flatMap(b => (b.copies ?? []).map(c => [c.file, c.other].sort().join(' ')))).size,
        'copy',
      ).replace('copys', 'copies'),
    ].filter(part => !part.startsWith('0 ')).join(' · ')
    const linesSince = linesShown(sumLines(features.map(f => linesIn(f.id))))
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
              <Text dimColor>
                {' '}· {plural(node.files, 'file')}
                {flagsIn(node.id).total > 0
                  ? ` · ${flagsIn(node.id).passed}/${flagsIn(node.id).total} flags`
                  : ' · no flags'}
              </Text>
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
            {isFresh(node.id) ? (
              <Box flexDirection="column">
                <Text size="caption" weight="semibold" color="warning">
                  {isNewHere(node.id) ? 'NEW' : ''}
                  {isNewHere(node.id) && changedIn(node.id).length > 0 ? ' · ' : ''}
                  {changedIn(node.id).length > 0
                    ? `changed · ${plural(changedIn(node.id).length, 'file')}`
                    : ''}
                </Text>
                {linesShown(linesIn(node.id)) !== '' ? (
                  <Text size="caption" color="warning">{linesShown(linesIn(node.id))}</Text>
                ) : null}
              </Box>
            ) : null}
            {rippleSaid(node.id) !== '' ? (
              <Box flexDirection="column" width={CARD_TEXT}>
                <Text size="caption" color="warning" maxLines={2}>{rippleSaid(node.id)}</Text>
              </Box>
            ) : null}
            {leftoversSaid(node.id) !== '' ? (
              <Box flexDirection="column" width={CARD_TEXT}>
                <Text size="caption" dimColor maxLines={2}>{leftoversSaid(node.id)}</Text>
              </Box>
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

    // One line of the index in a feature's details: what it is, and its
    // headline beside it, in two columns so the eye runs down one edge.
    // Pressed, it opens what is behind the line.
    const opened = await read($, openSectionsAtom)
    const section = (
      id: string,
      label: string,
      said: string,
      body: () => ReturnType<typeof Box> | null,
      look: { tone?: string; isForced?: boolean } = {},
    ) => {
      const isOpen = look.isForced === true || opened.includes('all') || opened.includes(id)

      return (
        <Box flexDirection="column" gap="sm">
          <Button
            key={`sec:${id}`}
            label={`${label}: ${said}`}
            plain
            onPress={() => setSections($, opened.includes(id) ? opened.filter(x => x !== id) : [...opened, id])}
          >
            <Box flexDirection="row" gap="md">
              <Box flexDirection="column" width={SECTION_LABEL}>
                <Text size="caption" weight="semibold" color={look.tone} dimColor={look.tone === undefined}>
                  {isOpen ? '▾' : '▸'} {label.toUpperCase()}
                </Text>
              </Box>
              <Box flexDirection="column" flexShrink={1}>
                <Text size="caption" color={look.tone} maxLines={1}>{said}</Text>
              </Box>
            </Box>
          </Button>
          {isOpen ? (
            <Box flexDirection="column" gap="sm" paddingLeft="md">{body()}</Box>
          ) : null}
        </Box>
      )
    }

    // A label and what it says, in two columns: the labels line up down one
    // edge, and a long value wraps under itself, not under its label.
    const pair = (label: string, value: ReturnType<typeof Box> | string, tone?: string) => (
      <Box flexDirection="row" gap="sm">
        <Box flexDirection="column" width={PAIR_LABEL}>
          <Text size="footnote" color={tone} dimColor={tone === undefined}>{label}</Text>
        </Box>
        <Box flexDirection="column" flexShrink={1}>
          {typeof value === 'string' ? <Text size="footnote" color={tone}>{value}</Text> : value}
        </Box>
      </Box>
    )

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
      const ownFlags = flagsTally(block.flags ?? [])
      const noteLine = ((notes[block.id] ?? '').split('\n').map(l => l.trim()).find(l => l !== '' && !l.startsWith('#')) ?? '').replace(/^[-*]\s+/, '')
      const changesSaid = [
        isNewHere(block.id) ? 'new' : '',
        changedIn(block.id).length > 0 ? plural(changedIn(block.id).length, 'file') : '',
        linesShown(linesIn(block.id)),
        growthIn(block.id) ? `grew ${growthIn(block.id)?.percent}%` : '',
      ].filter(Boolean).join(' · ')
      details = (
        <Box flexDirection="column" gap="md" paddingLeft="md" paddingY="sm">
          <Box flexDirection="column">
            <Text size="heading" weight="semibold">{block.name}</Text>
            <Text dimColor mono size="caption">{block.id}</Text>
          </Box>
          {block.summary ? <Text>{block.summary}</Text> : null}
            <Text>
              <Text color={STATUS_COLOR[picked.status]}>●</Text> {STATUS_WORD[picked.status]}
              {block.statusNote ? <Text dimColor> · {block.statusNote}</Text> : null}
            </Text>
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
              <Button key="sec-all" plain onPress={() => setSections($, opened.includes('all') ? [] : ['all'])}>
                {opened.includes('all') ? 'Collapse all' : 'Show all'}
              </Button>
            </Box>
            {block.id === focus ? (
              <Text dimColor size="caption">Claude starts from this feature and asks before editing unrelated ones.</Text>
            ) : null}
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
                <Button key={`fix-error:${owner.id}`} onPress={() => startFix($, owner.id)}>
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
          {/* The index: one line for each kind of thing known about the feature,
              with its headline. A line opens what is behind it, and stays open
              from one feature to the next. */}
          <Box flexDirection="column" gap="sm">
            {section(
              'flags',
              'Checkflags',
              (block.flags?.length ?? 0) === 0
                ? 'none yet'
                : `${ownFlags.failed > 0 ? `${ownFlags.failed} failed · ` : ''}${ownFlags.passed} of ${ownFlags.total} passed${ownFlags.unproven > 0 ? ` · ${ownFlags.unproven} not proven` : ''}`,
              () => (
          <Box flexDirection="column" gap="sm">
            {(block.flags?.length ?? 0) === 0 ? (
              <Text dimColor size="footnote">
                No flags yet. Press Test: Claude places a flag, a unit test, at each moving part
                of this feature. From then on the flags run by themselves when the feature
                changes, without Claude, and it is green only while every one of them passes.
              </Text>
            ) : (
              (block.flags ?? []).map((flag, i) => {
                const word = flagWord(flag)
                const isOpen = word === 'failed' || openFlag === `${block.id}#${i}`
                const tone = word === 'passed' ? STATUS_COLOR.working : word === 'failed' ? 'error' : undefined

                return (
                  <Box flexDirection="column" gap="sm">
                    <Button
                      key={`flag:${i}`}
                      label={`${flag.name}, ${word}`}
                      plain
                      onPress={() => update($, openFlagAtom, cur => (cur === `${block.id}#${i}` ? '' : `${block.id}#${i}`))}
                    >
                      {/* The mark says how it went; a word is added only when it did not pass. */}
                      <Text size="footnote">
                        <Text weight="semibold" color={tone} dimColor={tone === undefined}>{FLAG_MARK[word]}</Text>{' '}
                        <Text weight={isOpen ? 'semibold' : undefined}>{flag.name}</Text>
                        {word !== 'passed' ? <Text color={tone} dimColor={tone === undefined}> · {word}</Text> : null}{' '}
                        <Text dimColor>{isOpen ? '▾' : '▸'}</Text>
                      </Text>
                    </Button>
                    {isOpen ? (
                      <Box flexDirection="column" gap="sm" paddingLeft="md" paddingBottom="sm">
                        {pair('Checks', flag.checks || 'not said')}
                        {pair('Expects', flag.expects || 'not said')}
                        {word === 'failed'
                          ? pair('Got', flag.got ?? 'not captured: run the command below to see it', 'error')
                          : null}
                        {isProven(flag) ? (
                          pair(
                            'Test',
                            <Box flexDirection="column">
                              {flag.file ? (
                                <Text mono size="footnote" maxLines={1}>{cutStart(flag.file, FILE_IN_PAIR)}</Text>
                              ) : null}
                              <Text dimColor size="footnote" maxLines={2}>{flag.test}</Text>
                            </Box>,
                          )
                        ) : (
                          <Text dimColor size="caption">Words only: no test carries it yet, so it does not count.</Text>
                        )}
                      </Box>
                    ) : null}
                  </Box>
                )
              })
            )}
            {block.proof ? (
              <Box flexDirection="column" gap="sm">
                {pair('Command', <Text mono size="footnote">{block.proof.command}</Text>)}
                {pair(
                  'Last run',
                  quick[block.id]?.state === 'running'
                    ? 'running now'
                    : quick[block.id]?.state === 'unrun'
                      ? (quick[block.id]?.note ?? 'The command could not be run.')
                      : quick[block.id]?.state
                        ? when(new Date(quick[block.id]?.at ?? 0).toISOString())
                        : 'not yet in this session',
                )}
                {pair(
                  'By itself',
                  trusted.includes(`${root}\n${block.proof.command}`)
                    ? 'Yes: after every turn that changes this feature. No tokens.'
                    : 'Not yet: it runs by itself only once you allow it on this computer.',
                )}
                <Box flexDirection="row" flexWrap="wrap" gap="sm">
                  {quick[block.id]?.state !== 'running' && (
                    <Button key="quick" onPress={() => void runFlags($, [block.id], true)}>Run its flags</Button>
                  )}
                  {trusted.includes(`${root}\n${block.proof.command}`) ? (
                    <Button key="untrust" onPress={() => setTrust($, block.proof?.command ?? '', false)}>
                      Stop running them by itself
                    </Button>
                  ) : (
                    <Button key="trust" onPress={() => setTrust($, block.proof?.command ?? '', true)}>
                      Let them run by itself
                    </Button>
                  )}
                </Box>
              </Box>
            ) : null}
          </Box>
              ),
              { tone: ownFlags.failed > 0 ? 'error' : ownFlags.total > 0 && ownFlags.passed === ownFlags.total ? STATUS_COLOR.working : undefined, isForced: ownFlags.failed > 0 },
            )}
            {rippleIn(block.id).length > 0
              ? section('affected', 'May be affected', `by ${rippleIn(block.id).join(', ')}`, () => (
            <Box flexDirection="column" gap="sm">
              <Text size="footnote">
                {rippleIn(block.id).join(', ')} changed after this was last tested, and this
                feature relies on {rippleIn(block.id).length === 1 ? 'it' : 'them'}.
              </Text>
              <Box flexDirection="row" gap="sm">
                <Button key="retest" onPress={() => void startTest($, block.id)}>Retest</Button>
                <Button
                  key="dismiss-ripple"
                  onPress={() => {
                    const inside = new Set(idx.subtree(block.id))

                    return editBlocks($, b => {
                      if (!inside.has(b.id) || !b.ripple) return b
                      const { ripple: _ripple, ...rest } = b

                      return rest
                    })
                  }}
                >
                  Dismiss
                </Button>
              </Box>
            </Box>
                ), { tone: 'warning' })
              : null}
            {changesSaid !== ''
              ? section('changes', 'Changes', changesSaid, () => (
                  <Box flexDirection="column" gap="sm">
          {(isNewHere(block.id) || changedIn(block.id).length > 0) && (
            <Box flexDirection="column" gap="sm">
              {/* The count leads: a long path is cut at its end. */}
              {changedIn(block.id).slice(0, 12).map(file => (
                <Text mono size="footnote" wrap="truncate-start">
                  {linesShown(linesOfFile(block.id).get(file) ?? NO_LINES) !== ''
                    ? `${linesShown(linesOfFile(block.id).get(file) ?? NO_LINES).replace(/ lines?$/, '')}  `
                    : ''}
                  {file}
                </Text>
              ))}
              {changedIn(block.id).length > 12 && (
                <Text dimColor size="caption">and {changedIn(block.id).length - 12} more</Text>
              )}
              {block.changeNote ? (
                <Box flexDirection="column" gap="sm">
                  <Markdown text={block.changeNote.text} />
                  <Text dimColor size="caption">
                    Written {when(block.changeNote.at)} by Claude, from the changes themselves.
                  </Text>
                </Box>
              ) : null}
              {busy.explaining.includes(block.id) ? (
                <Progress label="Reading the changes" />
              ) : null}
              <Box flexDirection="row" flexWrap="wrap" gap="sm">
                {!busy.explaining.includes(block.id) && changedIn(block.id).length > 0 && (
                  <Button key="explain" onPress={() => void explainChanges($, block.id).catch(() => undefined)}>
                    {block.changeNote ? 'Explain again' : 'What changed here'}
                  </Button>
                )}
                <Button key="seen" onPress={() => markSeen($, block.id)}>Mark as seen</Button>
              </Box>
            </Box>
          )}
          {growthIn(block.id) && (
            <Box flexDirection="column" gap="sm">
              <Text size="footnote">
                {growthIn(block.id)?.net} more lines than when you last looked: {growthIn(block.id)?.percent}%
                larger. Worth a look at whether all of it belongs here.
              </Text>
            </Box>
          )}
                  </Box>
                ), { tone: 'warning' })
              : null}
            {leftoversSaid(block.id).replace(/^grew \d+%( · )?/, '') !== ''
              ? section('leftovers', 'Leftovers', leftoversSaid(block.id).replace(/^grew \d+%( · )?/, ''), () => (
            <Box flexDirection="column" gap="sm">
              {leftoversIn(block.id).unused.length > 0 && (
                <Box flexDirection="column">
                  <Text size="footnote">Nothing imports these files:</Text>
                  {leftoversIn(block.id).unused.slice(0, LEFTOVERS_SHOWN).map(file => (
                    <Text mono size="footnote" wrap="truncate-start">{file}</Text>
                  ))}
                </Box>
              )}
              {leftoversIn(block.id).unfinished.length > 0 && (
                <Box flexDirection="column">
                  <Text size="footnote">Lines that say the work is not finished:</Text>
                  {leftoversIn(block.id).unfinished.slice(0, LEFTOVERS_SHOWN).map(stub => (
                    <Text mono size="footnote" maxLines={2}>
                      {cutStart(`${stub.file}:${stub.line}`, PLACE_ON_CARD + 8)}  {stub.text}
                    </Text>
                  ))}
                </Box>
              )}
              {leftoversIn(block.id).copies.length > 0 && (
                <Box flexDirection="column">
                  <Text size="footnote">The same code is in two files:</Text>
                  {leftoversIn(block.id).copies.slice(0, LEFTOVERS_SHOWN).map(copy => (
                    <Text mono size="footnote" maxLines={2}>
                      about {copy.lines} lines · {copy.file} and {copy.other}
                    </Text>
                  ))}
                </Box>
              )}
              <Text dimColor size="caption">
                A file a framework or a config starts can look unused. Claude checks before removing anything.
              </Text>
              <Box flexDirection="row">
                <Button
                  key="cleanup"
                  onPress={() =>
                    $.prompt.submit({ text: cleanupBrief(block.name, block.id, inside(block.id)) }).then(() => undefined)
                  }
                >
                  Have Claude clean up
                </Button>
              </Box>
            </Box>
                ))
              : null}
            {section('ties', 'Connections', `relies on ${reliesOn(block.id).length} · affects ${affects(block.id).length}`, () => (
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
            ))}
            {section('notes', 'Notes', noteLine !== '' ? cut(noteLine, 70) : 'none yet', () => (
          <Box flexDirection="column" gap="sm">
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
            ))}
            {section(
              'log',
              'Log',
              history[0] ? cut(`${when(history[0].at)} · ${history[0].text}`, 70) : 'nothing yet',
              () => (
          <Box flexDirection="column">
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
              ),
            )}
            {section(
              'files',
              'Files',
              `${plural(files.length, 'file')}${entry.length > 0 ? ` · ${plural(entry.length, 'entrypoint')}` : ''}`,
              () => (
                <Box flexDirection="column" gap="sm">
          {entry.length > 0 && (
            <Box flexDirection="column">
              {entry.map(text => (
                <Text mono size="footnote">{text}</Text>
              ))}
            </Box>
          )}
          <Box flexDirection="column">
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
              ),
            )}
            {section('status', 'Mark by hand', 'needs testing, or broken', () => (
              <Box flexDirection="column" gap="sm">
            <Box flexDirection="row" flexWrap="wrap" gap="sm" alignItems="center">
              <Text dimColor size="caption">Mark as</Text>
              {STATUSES.filter(s => s !== 'working').map(s => (
                <Button
                  key={`status:${s}`}
                  onPress={() => setStatus($, block.id, s, 'you').then(() => undefined)}
                >
                  {s === 'untested' ? 'Needs testing' : 'Broken'}
                </Button>
              ))}
            </Box>
            <Text dimColor size="caption">Working is not set by hand: a feature is green while all its flags pass.</Text>
              </Box>
            ))}
          </Box>
          {picked.depth === 2 && picked.kids > 0 && (
            <Box flexDirection="row">
              <Button key="open" onPress={() => go({ view: block.id, selected: null })}>
                Open the {plural(picked.kids, 'part')} of {block.name}
              </Button>
            </Box>
          )}
        </Box>
      )
    }

    return (
      <Box flexDirection="column" position="relative">
        {/* The snow has a box of its own beside the pane's content, so it adds
            no row and no gap when it comes and goes. */}
        {wave ? snow() : null}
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
            <Box flexDirection="row" gap="sm">
              <Button key="report" onPress={() => openReport($)}>Report</Button>
              {!busy.isLooking && (
                <Button key="look" onPress={() => void lookForLeftovers($).catch(() => undefined)}>
                  Look for leftovers
                </Button>
              )}
              <Button key="remap" onPress={() => void runMapping($)}>Re-map</Button>
            </Box>
          )}
        </Box>
        {!isBusy(job) && (
          // One row that never changes height: while a wave runs, its line
          // takes the place of the button's caption, and Stop the place of the button.
          <Box flexDirection="row" alignItems="center" gap="md">
            {wave ? (
              <Button key="wave-stop" onPress={() => update($, waveAtom, () => null)}>Stop</Button>
            ) : (
              <Button key="wave" onPress={() => void sendWave($).catch(() => undefined)}>Send a wave</Button>
            )}
            <Box flexDirection="column" flexShrink={1}>
              {wave ? (
                <Text size="caption" maxLines={1}>
                  Wave · {wave.at + 1} of {wave.order.length} · {nameOf(waveAt ?? '')}
                </Text>
              ) : (
                <Text dimColor size="caption" maxLines={1}>Runs every feature's flags again. No tokens.</Text>
              )}
            </Box>
          </Box>
        )}
        {fixing && idx.byId.has(fixing.block) && (
          <Box flexDirection="row" flexWrap="wrap" alignItems="center" gap="md">
            <Text size="caption">
              Claude is fixing <Text weight="semibold">{nameOf(fixing.block)}</Text> · try {fixing.tries} of {FIX_TRIES} · until its flags pass
            </Text>
            <Button key="fix-stop" onPress={() => endFix($, `${nameOf(fixing.block)}: the fix was stopped.`)}>Stop</Button>
          </Box>
        )}
        {busy.reportDay !== '' && (
          <Box flexDirection="row" flexWrap="wrap" alignItems="center" gap="md">
            <Text size="caption">The report from {dayLabel(busy.reportDay)} is ready: what was done, and where it was left.</Text>
            <Button key="open-waiting-report" onPress={() => openReport($, busy.reportDay)}>Open it</Button>
          </Box>
        )}
        {busy.isLooking && <Progress label="Looking for unused and unfinished code" />}
        {leftoverTotal !== '' && (
          <Text dimColor size="caption">
            Leftovers: {leftoverTotal}
            {busy.lookedAt !== '' ? ` · looked ${when(busy.lookedAt)}` : ''}
          </Text>
        )}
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
        {affected.length > 0 && (
          <Box flexDirection="row" flexWrap="wrap" alignItems="center" gap="md">
            <Text size="caption" color="warning">
              {plural(affected.length, 'working feature')} may be affected by these changes
            </Text>
            <Button key="retest-affected" onPress={() => void queueTests($, affected.map(f => f.id))}>
              Retest {affected.length === 1 ? 'it' : 'them'}
            </Button>
          </Box>
        )}
        {(newCount > 0 || changedCount > 0) && (
          <Text size="caption" color="warning">
            Since you last looked: {plural(changedCount, 'feature')} changed
            {newCount > 0 ? ` · ${newCount} new` : ''}
            {linesSince !== '' ? ` · ${linesSince}` : ''}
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
        {PANE_GROUPS.map(group => {
          const inGroup = features.filter(f => groupOf(f) === group)
          // What is new or changed is mostly untested too: it can be tested from there.
          const testable =
            group === 'untested' || group === 'fresh'
              ? inGroup.filter(f => f.status === 'untested' && !isLinedUp(f.id))
              : []
          const groupLines = group === 'fresh' ? linesShown(sumLines(inGroup.map(f => linesIn(f.id)))) : ''

          return (
            <Box flexDirection="column" gap="md">
              <Box flexDirection="row" justifyContent="space-between" alignItems="center">
                <Text weight="semibold">
                  <Text color={GROUP_COLOR[group]}>●</Text> {GROUP_TITLE[group]}{' '}
                  <Text dimColor>
                    · {plural(inGroup.length, 'feature')}
                    {groupLines !== '' ? ` · ${groupLines}` : ''}
                  </Text>
                </Text>
                {testable.length > 1 && (
                  <Button
                    key={group === 'fresh' ? 'test-all:fresh' : 'test-all'}
                    onPress={() => void queueTests($, testable.map(f => f.id))}
                  >
                    Test all
                  </Button>
                )}
              </Box>
              {inGroup.length === 0 && (
                <Text dimColor size="caption">{GROUP_EMPTY[group]}</Text>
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
      </Box>
    )
  })
}
