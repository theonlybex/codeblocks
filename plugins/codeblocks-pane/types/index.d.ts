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
  // The error that made it broken, until it is fixed, tested or dismissed.
  error?: Fault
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
}

// One line of a block's history: an edit Claude made, a status change, a note,
// an error that was caught.
export type LogEntry = {
  at: string
  kind: 'edit' | 'status' | 'note' | 'error'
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
    }
  }
}
