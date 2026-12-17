// The feature map, in the same shape as `.codeblocks/map.json`.
// Whether a block works: tested and fine, built but not yet tested, or failing.
export type Status = 'working' | 'untested' | 'broken'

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

// One line of a block's history: an edit Claude made, a status change, a note.
export type LogEntry = {
  at: string
  kind: 'edit' | 'status' | 'note'
  text: string
  by: 'claude' | 'you'
  file?: string
  // The request Claude was working on when it made the edit.
  task?: string
  count?: number
}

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
    }
  }
}
