// The feature map, in the same shape as `.codeblocks/map.json`.
// Whether a block works: tested and fine, built but not yet tested, or failing.
export type Status = 'working' | 'untested' | 'broken'

// An error caught for a block: the line that says what went wrong, the file
// it points at, and where it was seen.
export type Fault = {
  text: string
  file: string
  line?: number
  // The lines around it, as they were printed.
  excerpt: string
  // 'command': a command Claude ran printed it. 'you': it was in your message.
  from: 'command' | 'you'
  command?: string
  at: string
}

// Lines of a file added and removed, as a diff counts them: a line that was
// changed is one removed and one added.
export type LineCount = { added: number; removed: number }

// A checkflag: a unit test placed at one moving part of a feature. It knows
// what the feature is expected to do there, and a run compares that with what
// happened. `file` and `test` name the test that carries it; a flag without
// them is words only, and does not count.
// No state means it has not been run on the code as it stands. `stale`: the
// feature was edited after the run, so its result no longer counts.
export type Flag = {
  name: string
  checks: string
  expects: string
  file?: string
  // The test's name, as the runner prints it.
  test?: string
  state?: 'passed' | 'failed'
  // What happened instead, from the run that failed.
  got?: string
  stale?: boolean
}

// The command that runs the feature's flags, kept so the plugin can run it
// again without an agent.
export type Proof = { command: string; at: string }

// A line that says the code is not finished: a TODO, a "not implemented".
export type Stub = { file: string; line: number; text: string }

// The same run of code in two files.
export type Copy = { file: string; other: string; lines: number }

export type Block = {
  id: string
  name: string
  parent: string | null
  summary?: string
  files: string[]
  entrypoints?: string[]
  // Absent reads as 'untested': nothing is green until someone checked it.
  status?: Status
  statusNote?: string
  // Added since you last looked at it.
  isNew?: boolean
  // Files added or edited since it was last tested or marked as seen.
  changed?: string[]
  // How many lines went in and out of each of those files over that time,
  // where it could be counted.
  lines?: Record<string, LineCount>
  // The error that made it broken, until it is fixed, tested or dismissed.
  error?: Fault
  // Features this one relies on that changed after it was last tested: it may
  // be affected. Block ids.
  ripple?: string[]
  flags?: Flag[]
  proof?: Proof
  // What changed, in plain words, written from the diff.
  changeNote?: { text: string; at: string }
  // The commit the feature was at when it was last tested or marked as seen.
  base?: string
  // Leftovers, from the last look over the whole project.
  unused?: string[]
  unfinished?: Stub[]
  copies?: Copy[]
  // Lines of code in the feature at that look.
  size?: number
}

export type Edge = {
  from: string
  to: string
  weight: number
  via?: { from: string; to: string }[]
}

export type FeatureMap = {
  project: string
  blocks: Block[]
  edges: Edge[]
  coverage?: { total: number; assigned: number; unassigned: string[] }
  // Files no block claimed, placed with their folder's neighbours.
  autoPlaced?: string[]
  generatedAt?: string
  // 'folders' when the map was built from the folder tree, without the model.
  groupedBy?: 'model' | 'folders'
  // The commit the project was at when the map was made: what "changed" is
  // measured from for a feature nobody has looked at since.
  base?: string
}

// One line of a block's history: an edit Claude made, a status change, a note,
// an error that was caught.
export type LogEntry = {
  at: string
  kind: 'edit' | 'status' | 'note' | 'error' | 'check'
  text: string
  by: 'claude' | 'you'
  file?: string
  // The request Claude was working on when it made the edit.
  task?: string
  count?: number
}

// What one loop (the main conversation, or a subagent) is doing right now.
export type Activity = { block: string; text: string; at: number }

// One feature being tested by its own agent.
export type TestRun = { block: string; agentId: string; startedAt: number; isRecorded: boolean }

// Each test is its own agent, and several run at once. "Test all" starts a few
// and keeps the rest in line.
export type Tests = {
  queue: string[]
  running: TestRun[]
  // Paused: the tests in flight finish, none starts from the line.
  isPaused: boolean
  // Agents told to stop: their tool calls are refused and their report dropped.
  stopped: string[]
}

// A feature's flags being run by the plugin itself.
export type Quick = { state: 'running' | 'passed' | 'failed' | 'unrun'; command: string; at: number; note?: string }

// A feature Claude is kept on until its flags pass: which try this is, and
// the focus to put back when it ends.
export type Fixing = { block: string; tries: number; focusBefore: string | null }

// A wave in flight: every feature's flags run again, one feature after the
// other, down the pane, while snow falls behind it. `at` is the place in
// `order` the wave has reached. Nothing in the pane moves while it runs:
// `groups` is where each feature sat when the wave began, and `held` what each
// block showed then that a result could add or take away (the button beside
// it, its "may be affected" line). Only the colours change, until it is over.
export type Wave = {
  order: string[]
  at: number
  groups: Record<string, string>
  held: Record<string, { slot: string; ripple: string }>
  // Errors caught when it began: the line that counts them stays as it was.
  faults: number
}

// A newer version on GitHub than the one installed, if any.
export type Release = { current: string; latest: string } | null

// Which level of the map the pane shows, and the block picked in it.
export type Nav = { view: string | null; selected: string | null }

export type Job = {
  phase: 'idle' | 'scanning' | 'grouping' | 'saving' | 'error'
  note: string
}

declare module 'claude-code' {
  interface PluginState {
    'codeblocks-pane': {
      map: Shaped<FeatureMap | null>
      nav: Shaped<Nav>
      job: Shaped<Job>
      log: Shaped<Record<string, LogEntry[]>>
      task: string
      // The block Claude is kept inside, or null.
      focus: string | null
      // Each block's notes file, by block id.
      notes: Shaped<Record<string, string>>
      // Blocks whose notes were handed over for the request in hand, as `<loop>|<block id>`.
      seen: string[]
      // Loops (the main conversation, each subagent) already given the feature index.
      briefed: string[]
      // What each loop is working on now, by loop id.
      activity: Shaped<Record<string, Activity>>
      tests: Shaped<Tests>
      release: Release
      // Quick checks in flight or just finished, by block id.
      quick: Shaped<Record<string, Quick>>
      fixing: Shaped<Fixing | null>
      wave: Shaped<Wave | null>
      // The flag opened in the details, as `<block id>#<its place>`, or ''.
      openFlag: string
      // The parts of a feature's details that are open, by name; 'all' for every one.
      openSections: string[]
      // Blocks edited in the turn in hand: what the re-check at its end starts from.
      touched: string[]
      // Commands this person allowed the plugin to run by itself, as `<root>\n<command>`.
      trusted: string[]
      // What the pane is doing beside the map: explaining a block's changes, looking for leftovers.
      // `reportDay`: an earlier day's report that has not been opened yet, or ''.
      busy: Shaped<{ explaining: string[]; isLooking: boolean; lookedAt: string; reportDay: string }>
      // The report shown in the pane, or null for the map.
      report: Shaped<{ day: string; text: string } | null>
    }
  }
}
