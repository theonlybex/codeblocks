import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import type { FeatureMap } from '../types'
import { commandShown, computeLevel, featureIndex, findFaults, indexMap, lineDelta, linesShown, paneGroup, statusOf, tally } from '../hooks/graph'
import { assemble, draftsFromFolders, parseDrafts } from '../hooks/mapping'
import { analyze, readAliases } from '../hooks/scan'

// A flag that passed: what a feature needs to start out green.
const PASSED = { name: 'It works', checks: 'It does its job.', expects: 'The right answer.', file: 'tests/it.test.ts', test: 'it works', state: 'passed' as const }

const PANE = {
  plugin: 'codeblocks-pane',
  component: 'Pane',
  requestId: 'codeblocks',
  props: {
    title: 'CodeBlocks',
    isFocused: false,
    bodyColumns: 56,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const MAP: FeatureMap = {
  project: 'shop',
  blocks: [
    { id: 'auth', name: 'Auth', parent: null, summary: 'Who the user is.', files: [] },
    { id: 'auth.login', name: 'Login', parent: 'auth', summary: 'Login form.', files: ['src/auth/login.tsx'], entrypoints: ['POST /api/login'], status: 'working', flags: [PASSED] },
    { id: 'auth.session', name: 'Session', parent: 'auth', files: ['src/auth/session.ts'] },
    { id: 'cart', name: 'Cart', parent: null, summary: 'The basket.', files: ['src/cart/store.ts'], status: 'broken' },
    { id: 'core', name: 'Core', parent: null, files: ['src/lib/db.ts', 'src/lib/ui.tsx'], status: 'working', flags: [PASSED] },
  ],
  edges: [
    { from: 'auth.login', to: 'auth.session', weight: 2 },
    { from: 'auth.login', to: 'core', weight: 2 },
    { from: 'cart', to: 'auth.session', weight: 1 },
  ],
  coverage: { total: 5, assigned: 5, unassigned: [] },
}

const DRAFTS = JSON.stringify({
  blocks: [
    { id: 'auth', name: 'Auth', parent: '', summary: 'Sign-in.', dirs: ['src/auth'], files: [], entrypoints: [] },
    { id: 'core', name: 'Core', parent: '', summary: 'Shared.', dirs: [], files: ['src/lib/db.ts'], entrypoints: [] },
  ],
})

const SOURCES: Record<string, string> = {
  'src/auth/login.tsx': "import { db } from '@/lib/db'\nimport { Button } from '../lib/ui'\nexport function LoginForm() {}",
  'src/auth/session.ts': "import { db } from '../lib/db'\nexport const session = 1",
  'src/lib/db.ts': 'export const db = {}',
  'src/lib/ui.tsx': 'export function Button() {}',
}

// A project folder with source files and no saved map.
function emptyProject(on: On, written: Map<string, string>) {
  mock.clock(on)
  on('command.register', () => ({ value: { command: 'codeblocks' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__codeblocks-pane__update_blocks' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.root', () => ({ value: '/work/shop' }))
  on('fs.exists', () => ({ value: false }))
  on('process.run', () => ({
    value: {
      exitCode: 0,
      stdout: [...Object.keys(SOURCES), 'README.md', 'node_modules/x/index.js'].join('\n'),
      stderr: '',
      isStdoutTruncated: false,
      isStderrTruncated: false,
    },
  }))
  on('fs.read', (_, e) => {
    const src = SOURCES[e.path.replace('/work/shop/', '')]
    if (src === undefined) throw new Error('missing')

    return { value: src }
  })
  on('fs.write', (_, e) => { written.set(e.path, e.text); return { value: undefined } })
}

const USAGE = { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }

// Every part of a feature's details is open, as for someone who pressed "Show all".
const openAll = (on: On) =>
  on('store.get', (_, e) => ({ value: ((e as unknown as { key: string }).key === 'sections' ? '["all"]' : undefined) as never }))

test('a level shows features with their parts, each with a rolled-up status', () => {
  const idx = indexMap(MAP)
  const level = computeLevel(MAP, idx, null)
  expect(level.nodes.map(n => `${n.id}:${n.depth}:${n.status}`)).toEqual([
    'auth:1:untested',
    'auth.login:2:working',
    'auth.session:2:untested',
    'cart:1:broken',
    'core:1:working',
  ])
  // A feature and its own part are never "linked": that is the grouping.
  expect(level.links.map(l => `${l.a}|${l.b}`).sort()).toEqual([
    'auth.login|auth.session', 'auth.login|core', 'auth.session|cart',
  ])
  expect(statusOf(idx, ['auth.login', 'core'])).toBe('working')
  // An index line is a whole sentence, or is cut at a word and marked.
  const long: FeatureMap = {
    project: 'p',
    blocks: [{ id: 'a', name: 'A', parent: null, summary: `${'word '.repeat(40)}end. Second sentence.`, files: ['a.ts'] }],
    edges: [],
  }
  const row = featureIndex(long, indexMap(long)).split('\n').find(l => l.startsWith('- A')) ?? ''
  expect(row.endsWith('word…')).toBe(true)
  expect(row.length < 170).toBe(true)
  expect(featureIndex(MAP, idx)).toContain('- Cart (`cart`): The basket.')
  expect(tally(level)).toEqual({ working: 2, untested: 1, broken: 1 })
})

test('the scan resolves aliases and relative imports', () => {
  const has = (p: string) => p in SOURCES
  const aliases = readAliases(['{ // note\n "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }'])
  const login = analyze('src/auth/login.tsx', SOURCES['src/auth/login.tsx']!, has, aliases)
  expect(login.imports).toEqual(['src/lib/db.ts', 'src/lib/ui.tsx'])
  expect(login.symbols).toEqual(['LoginForm'])
})

test('every file lands in one block, and edges come from imports', () => {
  const has = (p: string) => p in SOURCES
  const files = Object.keys(SOURCES).map(p => analyze(p, SOURCES[p]!, has, readAliases([])))
  const map = assemble('shop', { files, isCut: false }, parseDrafts(DRAFTS))
  const placed = map.blocks.flatMap(b => b.files).sort()
  expect(placed).toEqual(Object.keys(SOURCES).sort())
  // ui.tsx was claimed by nobody: it joins db.ts, its folder's neighbour.
  expect(map.blocks.find(b => b.id === 'core')?.files.sort()).toEqual(['src/lib/db.ts', 'src/lib/ui.tsx'])
  expect(map.autoPlaced).toEqual(['src/lib/ui.tsx'])
  expect(map.edges.map(e => `${e.from}>${e.to}:${e.weight}`)).toEqual(['auth>core:3'])
})

test('a large folder is split into its sub-folders', () => {
  const paths = [
    'app/main.ts',
    ...Array.from({ length: 4 }, (_, i) => `app/shop/cart/c${i}.ts`),
    ...Array.from({ length: 4 }, (_, i) => `app/shop/pay/p${i}.ts`),
    'app/admin/a.ts',
  ]
  const files = paths.map(path => ({ path, lines: 1, symbols: [], routes: [], imports: [] }))
  const ids = draftsFromFolders({ files, isCut: false }).map(d => d.id)
  expect(ids).toEqual(['root', 'admin', 'shop', 'shop.cart', 'shop.pay'])
})

test('every block is a button; pressing one shows its status and log, and marks and edits land there', async ($, on) => {
  const written = new Map<string, string>()
  let onDisk = JSON.stringify(MAP)
  let mtimeMs = 1
  const clock = mock.clock(on)
  on('fs.stat', () => ({ value: { kind: 'file' as const, size: onDisk.length, mtimeMs, isLink: false } }))
  on('command.register', () => ({ value: { command: 'codeblocks' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__codeblocks-pane__update_blocks' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.root', () => ({ value: '/work/shop' }))
  openAll(on)
  on('fs.exists', (_, e) => ({ value: e.path.endsWith('map.json') }))
  on('fs.read', () => ({ value: onDisk }))
  on('fs.write', (_, e) => { written.set(e.path, e.text); return { value: undefined } })
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('tool.call', () => ({ result: {} }))

  await $.session.start({ cwd: '/work/shop', surface: 'desktop', isInteractive: true })

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /^shop$/ }))?.text).toBe('shop')
    // Features and their parts are all buttons, on one screen.
    expect(await ui.find({ key: 'block:auth' })).toBeDefined()
    expect(await ui.find({ key: 'block:auth.login' })).toBeDefined()
    await ui.press({ key: 'block:cart' })
    expect(await ui.find({ type: 'Text', text: /The basket/ })).toBeDefined()
    // A second press on the same button lets go of it.
    await ui.press({ key: 'block:cart' })
    expect(await ui.find({ type: 'Text', text: /The basket/ })).toBeUndefined()
    await ui.unmount()
  }

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'block:cart' })
  expect(await ui.find({ type: 'Text', text: /Nothing recorded yet/ })).toBeDefined()
  // Cart imports from Auth's Session: Auth's button says so, and Cart's
  // details name it as what Cart relies on.
  expect(await ui.find({ type: 'Text', text: /Cart relies on this/ })).toBeDefined()
  expect(await ui.find({ key: 'relies:auth' })).toBeDefined()
  expect(await ui.find({ key: 'affects:auth' })).toBeUndefined()
  // Features sit in three groups by status: Core works, Auth is unproven, Cart is broken.
  expect(await ui.find({ type: 'Text', text: /Working · 1 feature/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Needs testing · 1 feature/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Broken · 1 feature/ })).toBeDefined()

  // Green is not given by hand: only its flags make a feature working.
  expect(await ui.find({ key: 'status:working' })).toBeUndefined()
  await ui.press({ key: 'status:untested' })
  expect(await ui.find({ type: 'Text', text: /You: Marked needs testing/ })).toBeDefined()
  const saved = JSON.parse(written.get('/work/shop/.codeblocks/map.json') ?? '{}') as FeatureMap
  expect(saved.blocks.find(b => b.id === 'cart')?.status).toBe('untested')

  // An edit Claude makes to a file of the block is logged with the request.
  await $.prompt.submit({ text: 'fix the cart total', wait: true, origin: { kind: 'composer' } })
  await $.tool.call({ tool: 'Edit', file_path: '/work/shop/src/cart/store.ts', old_string: 'a', new_string: 'b' })
  await $.tool.call({ tool: 'Edit', file_path: '/work/shop/src/cart/store.ts', old_string: 'b', new_string: 'c' })
  expect(await ui.find({ type: 'Text', text: /Edited src\/cart\/store\.ts ×2/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /for: fix the cart total/ })).toBeDefined()
  expect(written.has('/work/shop/.codeblocks/log.json')).toBe(true)

  // Claude's own tool marks a block and leaves a note in its log.
  const ran = await $.tool.run({
    tool: 'mcp__codeblocks-pane__update_blocks',
    tool_use_id: 'toolu_1',
    updates: [{ block: 'Cart', status: 'broken', note: 'total is off by one' }],
  })
  expect(String(ran.result)).toContain('Cart: marked broken')
  expect(await ui.find({ type: 'Text', text: /Claude: Marked broken: total is off by one/ })).toBeDefined()

  // A connection jumps to the block it names.
  await ui.press({ key: 'relies:auth' })
  expect(await ui.find({ type: 'Text', text: /Who the user is/ })).toBeDefined()

  // A map changed on disk (by Claude, or by hand) reaches the open pane.
  await clock.advance(4000)
  onDisk = JSON.stringify({ ...MAP, blocks: [...MAP.blocks, { id: 'mail', name: 'Mail', parent: null, files: ['src/mail.ts'] }] })
  mtimeMs = 2
  expect(await ui.find({ key: 'block:mail' })).toBeUndefined()
  await clock.advance(4000)
  expect(await ui.find({ key: 'block:mail' })).toBeDefined()
  await ui.unmount()
})

test('with no map, one press reads the project once and Claude groups it', async ($, on) => {
  const written = new Map<string, string>()
  let asked = 0
  emptyProject(on, written)
  on('model.complete', () => {
    asked++

    return { value: { isAnswered: true as const, text: DRAFTS, usage: USAGE } }
  })

  await $.session.start({ cwd: '/work/shop', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /No feature map yet/ })).toBeDefined()

  await ui.press({ key: 'map' })
  expect(asked).toBe(1)
  expect([...written.keys()]).toEqual(['/work/shop/.codeblocks/map.json'])
  expect(await ui.find({ key: 'block:auth' })).toBeDefined()
  expect(await ui.find({ key: 'block:core' })).toBeDefined()
  // Nothing is green until someone checked it.
  expect(await ui.find({ type: 'Text', text: /Needs testing · 2 features/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Working · 0 features/ })).toBeDefined()
  await ui.unmount()
})

test('when Claude cannot be reached there is no silent fallback: the pane says so', async ($, on) => {
  const written = new Map<string, string>()
  emptyProject(on, written)
  on('model.complete', () => ({
    value: { isAnswered: false as const, reason: 'api-error' as const, status: null, error: 'unknown' as never, usage: USAGE },
  }))

  await $.session.start({ cwd: '/work/shop', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'map' })
  expect(await ui.find({ type: 'Text', text: /Claude could not be reached/ })).toBeDefined()
  expect(written.size).toBe(0)
  expect(await ui.find({ key: 'map-folders' })).toBeDefined()
  await ui.unmount()
})

test('map by folders builds the map with no model call', async ($, on) => {
  const written = new Map<string, string>()
  let asked = 0
  emptyProject(on, written)
  on('model.complete', () => { asked++; throw new Error('must not be called') })

  await $.session.start({ cwd: '/work/shop', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'map-folders' })

  expect(asked).toBe(0)
  const map = JSON.parse(written.get('/work/shop/.codeblocks/map.json') ?? '{}') as FeatureMap
  expect(map.groupedBy).toBe('folders')
  // src/ is shared by every file, so the blocks are the folders inside it.
  expect(map.blocks.map(b => b.id).sort()).toEqual(['auth', 'lib'])
  expect(map.blocks.flatMap(b => b.files).sort()).toEqual(Object.keys(SOURCES).sort())
  expect(map.edges.map(e => `${e.from}>${e.to}:${e.weight}`)).toEqual(['auth>lib:3'])
  expect(await ui.find({ key: 'block:auth' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Grouped by folders/ })).toBeDefined()
  await ui.unmount()
})

test('focus: one press keeps Claude in a feature, with its context and an ask before unrelated edits', async ($, on) => {
  const written = new Map<string, string>()
  const removed: string[] = []
  const seen: string[] = []
  mock.clock(on)
  on('fs.stat', () => ({ value: { kind: 'file' as const, size: 1, mtimeMs: 1, isLink: false } }))
  on('command.register', () => ({ value: { command: 'codeblocks' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__codeblocks-pane__update_blocks' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.root', () => ({ value: '/work/shop' }))
  openAll(on)
  on('fs.exists', (_, e) => ({ value: e.path.endsWith('map.json') || written.has(e.path) }))
  on('fs.read', () => ({ value: JSON.stringify(MAP) }))
  on('fs.write', (_, e) => { written.set(e.path, e.text); return { value: undefined } })
  on('fs.remove', (_, e) => { removed.push(e.path); written.delete(e.path); return { value: undefined } })
  on('prompt.submit', (_, e) => { seen.push((e.context ?? []).join('\n')); return { text: e.text } })
  on('tool.check', () => ({ decision: 'allow' as const }))

  await $.session.start({ cwd: '/work/shop', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const edit = (file: string) => $.tool.check({ tool: 'Edit', input: { file_path: `/work/shop/${file}` } })

  // With no focus, nothing is added and nothing is asked.
  await $.prompt.submit({ text: 'hello', wait: true, origin: { kind: 'composer' } })
  expect(seen[0]).toContain('CodeBlocks: the features of this project')
  expect(seen[0]?.includes('CodeBlocks focus')).toBe(false)
  expect((await edit('src/lib/db.ts')).decision).toBe('allow')

  await ui.press({ key: 'block:cart' })
  await ui.press({ key: 'focus' })
  expect(written.get('/work/shop/.codeblocks/focus.json')).toContain('"blockId": "cart"')
  expect(await ui.find({ type: 'Text', text: /Claude is focused here/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /You: Focused Claude on this feature/ })).toBeDefined()

  await $.prompt.submit({ text: 'fix the total', wait: true, origin: { kind: 'composer' } })
  expect(seen[1]).toContain('CodeBlocks focus: Cart')
  expect(seen[1]).toContain('- src/cart/store.ts')
  expect(seen[1]).toContain('uses Session')

  // Its own file and a connected block's file pass; an unrelated one asks.
  expect((await edit('src/cart/store.ts')).decision).toBe('allow')
  expect((await edit('src/auth/session.ts')).decision).toBe('allow')
  expect((await edit('src/cart/new-file.ts')).decision).toBe('allow')
  const asked = await edit('src/lib/db.ts')
  expect(asked.decision).toBe('ask')
  expect(asked.reason).toContain('belongs to Core')
  expect((await $.tool.check({ tool: 'Read', input: { file_path: '/work/shop/src/lib/db.ts' } })).decision).toBe('allow')

  await ui.press({ key: 'focus-off' })
  expect(removed).toEqual(['/work/shop/.codeblocks/focus.json'])
  expect((await edit('src/lib/db.ts')).decision).toBe('allow')
  await $.prompt.submit({ text: 'bye', wait: true, origin: { kind: 'composer' } })
  expect(seen[2]).toBe('')
  await ui.unmount()
})

test('notes: handed over the first time Claude opens a file of a feature, parent first, once per request', async ($, on) => {
  const files = new Map<string, string>([
    ['/work/shop/.codeblocks/map.json', JSON.stringify(MAP)],
    ['/work/shop/.codeblocks/notes/auth.md', '# Auth\n- Sessions are cookies.'],
    ['/work/shop/.codeblocks/notes/auth.login.md', '# Login\n- The form posts to /api/login.'],
  ])
  mock.clock(on)
  on('fs.stat', () => ({ value: { kind: 'file' as const, size: 1, mtimeMs: 1, isLink: false } }))
  on('command.register', () => ({ value: { command: 'codeblocks' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__codeblocks-pane__update_blocks' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.root', () => ({ value: '/work/shop' }))
  openAll(on)
  on('fs.exists', (_, e) => ({ value: files.has(e.path) }))
  on('fs.read', (_, e) => {
    const text = files.get(e.path)
    if (text === undefined) throw new Error('missing')

    return { value: text }
  })
  on('fs.write', (_, e) => { files.set(e.path, e.text); return { value: undefined } })
  const prompts: string[] = []
  on('prompt.submit', (_, e) => { prompts.push((e.context ?? []).join('\n')); return { text: e.text } })
  on('tool.call', () => ({ result: {} }))

  await $.session.start({ cwd: '/work/shop', surface: 'desktop', isInteractive: true })

  // The overarching index comes with the session's first prompt, and only that one.
  await $.prompt.submit({ text: 'hello', wait: true, origin: { kind: 'composer' } })
  expect(prompts[0]).toContain('CodeBlocks: the features of this project')
  expect(prompts[0]).toContain('- Auth (`auth`): Who the user is.')
  expect(prompts[0]).toContain('  - Login (`auth.login`): Login form.')
  await $.prompt.submit({ text: 'again', wait: true, origin: { kind: 'composer' } })
  expect(prompts[1]).toBe('')

  const open = async (file: string) =>
    ((await $.tool.call({ tool: 'Read', file_path: `/work/shop/${file}` })).context ?? []).join('\n')

  // Arriving at a part brings the feature's notes, then the part's.
  const first = await open('src/auth/login.tsx')
  expect(first).toContain('You are now in the feature "Auth"')
  expect(first).toContain('Sessions are cookies.')
  expect(first).toContain('You are now in the feature "Auth → Login"')
  expect(first).toContain('The form posts to /api/login.')
  expect(first.indexOf('Sessions are cookies.') < first.indexOf('The form posts')).toBe(true)
  expect(first).toContain('Relies on: Session, Core. Changing it affects: nothing else.')

  // Nothing is repeated within the request, and a sibling part brings only its own.
  expect(await open('src/auth/login.tsx')).toBe('')
  const sibling = await open('src/auth/session.ts')
  expect(sibling).toContain('You are now in the feature "Auth → Session"')
  expect(sibling).toContain('None yet.')
  expect(sibling.includes('Sessions are cookies.')).toBe(false)
  // A file outside the project brings nothing.
  expect(await open('../elsewhere/x.ts')).toBe('')
  // A subagent has read none of it: it is handed the notes for itself.
  const sub = await $.tool.call({ tool: 'Read', file_path: '/work/shop/src/auth/login.tsx', agentId: 'agent-7' })
  expect((sub.context ?? []).join('\n')).toContain('The form posts to /api/login.')
  // Its first arrival also brings the index; the main conversation's did not.
  expect((sub.context ?? []).join('\n')).toContain('CodeBlocks: the features of this project')
  expect(first.includes('CodeBlocks: the features of this project')).toBe(false)
  const again = await $.tool.call({ tool: 'Read', file_path: '/work/shop/src/auth/login.tsx', agentId: 'agent-7' })
  expect(again.context ?? []).toEqual([])

  // A new request starts over.
  await $.prompt.submit({ text: 'next task', wait: true, origin: { kind: 'composer' } })
  expect(await open('src/auth/login.tsx')).toContain('The form posts to /api/login.')

  // What Claude learns is added to the feature's notes file and handed over next time.
  const ran = await $.tool.run({
    tool: 'mcp__codeblocks-pane__update_blocks',
    tool_use_id: 'toolu_2',
    updates: [{ block: 'cart', learned: 'Totals are kept in cents, never floats.' }],
  })
  expect(String(ran.result)).toContain('Cart: saved to its notes.')
  const saved = files.get('/work/shop/.codeblocks/notes/cart.md') ?? ''
  expect(saved.startsWith('# Cart\n')).toBe(true)
  expect(saved).toContain('Totals are kept in cents, never floats.')
  expect(await open('src/cart/store.ts')).toContain('Totals are kept in cents, never floats.')

  // The pane shows the notes of the pressed feature.
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'block:cart' })
  expect(await ui.find({ type: 'Markdown' })).toBeDefined()
  expect(await ui.find({ key: 'write-notes' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Claude: Added to the notes: Totals are kept in cents/ })).toBeDefined()
  await ui.unmount()
})

test('testing: each press starts its own agent, shown live beside the feature, moving it to green or leaving a reason', async ($, on) => {
  const TWO: FeatureMap = {
    project: 'shop',
    blocks: [
      { id: 'cart', name: 'Cart', parent: null, summary: 'The basket.', files: ['src/cart/store.ts'] },
      { id: 'mail', name: 'Mail', parent: null, files: ['src/mail/send.ts'] },
      { id: 'core', name: 'Core', parent: null, files: ['src/lib/db.ts'], status: 'working', flags: [PASSED] },
    ],
    edges: [],
  }
  const files = new Map<string, string>([
    ['/work/shop/.codeblocks/map.json', JSON.stringify(TWO)],
    ['/work/shop/.codeblocks/notes/testing.md', 'Run `npm test`.'],
  ])
  const briefs: string[] = []
  const started: string[] = []
  mock.clock(on)
  on('fs.stat', () => ({ value: { kind: 'file' as const, size: 1, mtimeMs: 1, isLink: false } }))
  on('command.register', () => ({ value: { command: 'codeblocks' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__codeblocks-pane__update_blocks' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.root', () => ({ value: '/work/shop' }))
  openAll(on)
  on('fs.exists', (_, e) => ({ value: files.has(e.path) }))
  on('fs.read', (_, e) => {
    const text = files.get(e.path)
    if (text === undefined) throw new Error('missing')

    return { value: text }
  })
  on('fs.write', (_, e) => { files.set(e.path, e.text); return { value: undefined } })
  on('tool.call', () => ({ result: {} }))
  on('turn.complete', () => ({ text: '' }))
  on('process.run', (_, e) => {
    const argv = (e as unknown as { argv: string[] }).argv
    const isFlags = argv[0] === 'sh' && argv[2] === 'npm test -- cart'

    return { value: { exitCode: isFlags ? 0 : 1, stdout: isFlags ? ' ✓ adds an item' : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('agent.report', (_, e) => ({ text: e.text }))
  on('agent.spawn', (_, e) => {
    briefs.push(e.prompt)
    started.push(e.description)

    return { model: 'test-model' }
  })
  // The start names no agent here, so the plugin finds it in the list by its description.
  on('agent.list', () => ({
    value: started.map((description, i) => ({
      id: `agent-${i + 1}`,
      description,
      type: 'general-purpose',
      status: 'running',
    })) as never,
  }))

  await $.session.start({ cwd: '/work/shop', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  // A strip with no end in sight is drawn as its label and "Running…".
  const labels = async () => [
    ...new Set(
      (await ui.findAll({ type: 'Text' }))
        .map(t => t.text)
        .filter(t => t.endsWith(' Running…'))
        .map(t => t.replace(/ Running…$/, '')),
    ),
  ]
  const report = (agentId: string, text: string) =>
    $.agent.report({ agentId, subagentType: 'general-purpose', provider: { plugin: 'engine', tier: 'core' } as never, status: 'completed', text })

  // Each feature that needs testing has its own Test button; a tested one has none beside it.
  expect(await ui.find({ key: 'test:cart' })).toBeDefined()
  expect(await ui.find({ key: 'test:mail' })).toBeDefined()
  expect(await ui.find({ key: 'test:core' })).toBeUndefined()

  // One press: one agent, briefed with the feature, its files, the project's testing note and the rules.
  await ui.press({ key: 'test:cart' })
  expect(briefs.length).toBe(1)
  expect(briefs[0]).toContain('The feature is "Cart" (`cart`)')
  expect(briefs[0]).toContain('src/cart/store.ts')
  expect(briefs[0]).toContain('Run `npm test`.')
  expect(briefs[0]).toContain('Place one flag at each: a unit test')
  expect(briefs[0]).toContain('Never bend a flag to make it pass')
  expect(await labels()).toContain('Testing Cart · starting…')
  // Where the Test button was, there is now a way to stop this one test.
  expect(await ui.find({ key: 'test:cart' })).toBeUndefined()
  expect(await ui.find({ key: 'stop:cart' })).toBeDefined()

  // A second press does not wait for the first: both are tested at once.
  expect(await ui.find({ key: 'test:mail' })).toBeDefined()
  await ui.press({ key: 'test:mail' })
  expect(briefs.length).toBe(2)
  expect(briefs[1]).toContain('The feature is "Mail" (`mail`)')
  expect(await labels()).toContain('Testing Cart · starting…')
  expect(await labels()).toContain('Testing Mail · starting…')

  // What each agent does shows on its own feature while it happens.
  await $.tool.call({ tool: 'Bash', command: 'npm test -- cart', agentId: 'agent-1' })
  expect(await labels()).toContain('Testing Cart · running npm test -- cart')
  // An agent starts its commands by moving to the project: the line shows what runs, not where.
  await $.tool.call({ tool: 'Bash', command: 'cd "/work/shop" && npm test -- cart', agentId: 'agent-1' })
  expect(await labels()).toContain('Testing Cart · running npm test -- cart')
  expect(await labels()).toContain('Testing Mail · starting…')

  // The first records a pass: Cart turns green while Mail is still being tested.
  await $.tool.run({
    tool: 'mcp__codeblocks-pane__update_blocks',
    tool_use_id: 'toolu_3',
    agentId: 'agent-1',
    // The agent places the flags and names the command; the plugin runs it and colours the feature.
    updates: [{
      block: 'cart',
      note: 'placed on the total',
      learned: 'Test with `npm test -- cart`.',
      flags: [{ name: 'Adding an item', checks: 'Adding an item raises the total.', expects: 'The total grows by the price.', file: 'tests/cart.test.ts', test: 'adds an item' }],
      command: 'npm test -- cart',
    }],
  } as never)
  const reply = await report('agent-1', 'Recorded cart as working.')
  expect(reply.consumed).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Working · 2 features/ })).toBeDefined()
  expect(await labels()).toContain('Testing Mail · starting…')
  expect((await labels()).some(l => l.startsWith('Testing Cart'))).toBe(false)

  // An agent that leaves no result does not change the colour: the log says why.
  await report('agent-2', 'I found no way to run it.')
  expect(await labels()).toEqual([])
  expect(await ui.find({ type: 'Text', text: /Needs testing · 1 feature/ })).toBeDefined()
  await ui.press({ key: 'block:mail' })
  expect(await ui.find({ type: 'Text', text: /The test ended without a result \(completed\): I found no way to run it/ })).toBeDefined()

  // Someone else's agent report is left alone.
  expect((await report('agent-99', 'unrelated')).text).toBe('unrelated')

  // Claude working in a feature shows beside it, until the turn ends.
  await $.tool.call({ tool: 'Read', file_path: '/work/shop/src/lib/db.ts' })
  expect(await labels()).toContain('Claude is working on Core · reading src/lib/db.ts')
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' } as never)
  expect(await labels()).toEqual([])

  // Green expires: an edit to a tested feature sends it back to yellow.
  await $.tool.call({ tool: 'Edit', file_path: '/work/shop/src/cart/store.ts', old_string: 'a', new_string: 'b' })
  expect(await ui.find({ type: 'Text', text: /Working · 1 feature/ })).toBeDefined()
  await ui.press({ key: 'block:cart' })
  expect(await ui.find({ type: 'Text', text: /changed since it was tested \(src\/cart\/store\.ts\)/ })).toBeDefined()
  await ui.unmount()
})

test('test all starts a few at once and keeps the rest in line, which Pause holds and Stop all ends', async ($, on) => {
  const SIX: FeatureMap = {
    project: 'big',
    blocks: Array.from({ length: 6 }, (_, i) => ({ id: `f${i}`, name: `Feature ${i}`, parent: null, files: [`f${i}/a.ts`] })),
    edges: [],
  }
  const files = new Map<string, string>([['/work/big/.codeblocks/map.json', JSON.stringify(SIX)]])
  const started: string[] = []
  const clock = mock.clock(on)
  on('fs.stat', () => ({ value: { kind: 'file' as const, size: 1, mtimeMs: 1, isLink: false } }))
  on('command.register', () => ({ value: { command: 'codeblocks' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__codeblocks-pane__update_blocks' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.root', () => ({ value: '/work/big' }))
  openAll(on)
  on('fs.exists', (_, e) => ({ value: files.has(e.path) }))
  on('fs.read', (_, e) => {
    const text = files.get(e.path)
    if (text === undefined) throw new Error('missing')

    return { value: text }
  })
  on('fs.write', (_, e) => { files.set(e.path, e.text); return { value: undefined } })
  on('tool.check', () => ({ decision: 'allow' as const }))
  on('agent.report', (_, e) => ({ text: e.text }))
  on('agent.spawn', (_, e) => { started.push(e.description); return { model: 'test-model' } })
  on('agent.list', () => ({
    value: started.map((description, i) => ({ id: `agent-${i + 1}`, description, type: 'general-purpose', status: 'running' })) as never,
  }))

  await $.session.start({ cwd: '/work/big', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const done = (agentId: string) =>
    $.agent.report({ agentId, subagentType: 'general-purpose', provider: { plugin: 'engine', tier: 'core' } as never, status: 'completed', text: '' })

  await ui.press({ key: 'test-all' })
  expect(started.length).toBe(4)
  expect(await ui.find({ type: 'Text', text: /^2 features waiting to be tested$/ })).toBeDefined()

  // Paused: a finished test frees a place, and nothing takes it.
  await ui.press({ key: 'tests-pause' })
  await done('agent-1')
  await clock.advance(300)
  expect(started.length).toBe(4)
  expect(await ui.find({ type: 'Text', text: /Paused · 2 features waiting/ })).toBeDefined()

  // Continue: the line moves again.
  await ui.press({ key: 'tests-continue' })
  expect(started.length).toBe(5)

  // Stop all: nothing is left running or waiting, and the stopped agents run nothing more.
  await ui.press({ key: 'tests-stop' })
  expect(await ui.find({ key: 'tests-stop' })).toBeUndefined()
  expect((await $.tool.check({ tool: 'Bash', input: { command: 'npm test' }, agentId: 'agent-2' })).decision).toBe('deny')
  await clock.advance(300)
  expect(started.length).toBe(5)
  await ui.unmount()
})

test('keeping up: edits and new files show as changed or new, tests can be paused and stopped, and a release is announced', async ($, on) => {
  const TWO: FeatureMap = {
    project: 'shop',
    blocks: [
      { id: 'cart', name: 'Cart', parent: null, summary: 'The basket.', files: ['src/cart/store.ts'] },
      { id: 'mail', name: 'Mail', parent: null, files: ['src/mail/send.ts'] },
      { id: 'core', name: 'Core', parent: null, files: ['src/lib/db.ts'], status: 'working', flags: [PASSED] },
    ],
    edges: [{ from: 'cart', to: 'core', weight: 1 }, { from: 'mail', to: 'core', weight: 1 }],
  }
  const files = new Map<string, string>([['/work/shop/.codeblocks/map.json', JSON.stringify(TWO)]])
  let listing = ['src/cart/store.ts', 'src/mail/send.ts', 'src/lib/db.ts']
  let spawned = 0
  mock.clock(on)
  on('fs.stat', () => ({ value: { kind: 'file' as const, size: 1, mtimeMs: 1, isLink: false } }))
  on('command.register', () => ({ value: { command: 'codeblocks' } }))
  on('command.run', () => ({ text: '' }))
  on('tool.register', () => ({ value: { tool: 'mcp__codeblocks-pane__update_blocks' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.copy', () => ({ value: { isCopied: true } as never }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.root', () => ({ value: '/work/shop' }))
  on('process.run', () => ({
    value: { exitCode: 0, stdout: listing.join('\n'), stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  }))
  on('fs.exists', (_, e) => ({ value: files.has(e.path) }))
  on('fs.read', (_, e) => {
    // The plugin reads its own manifest to know which version it is.
    if (e.path.endsWith('/.claude-plugin/plugin.json')) {
      return { value: JSON.stringify({ version: '0.3.0', repository: 'https://github.com/someone/codeblocks' }) }
    }
    const text = files.get(e.path)
    if (text === undefined) throw new Error('missing')

    return { value: text }
  })
  on('fs.write', (_, e) => { files.set(e.path, e.text); return { value: undefined } })
  openAll(on)
  on('store.set', () => ({ value: undefined as never }))
  on('http.fetch', () => ({
    value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ version: '0.9.0' }) },
  }))
  on('tool.call', () => ({ result: {} }))
  on('tool.check', () => ({ decision: 'allow' as const }))
  on('turn.complete', () => ({ text: '' }))
  on('agent.report', (_, e) => ({ text: e.text }))
  on('agent.spawn', () => { spawned++; return { model: 'test-model' } })
  on('agent.list', () => ({
    value: Array.from({ length: spawned }, (_, i) => ({
      id: `agent-${i + 1}`,
      description: `Test ${i === 0 ? 'Cart' : 'Mail'} (CodeBlocks)`,
      type: 'general-purpose',
      status: 'running',
    })) as never,
  }))

  await $.session.start({ cwd: '/work/shop', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const refresh = () => $.command.run({ command: 'codeblocks', args: '', origin: { kind: 'composer' } } as never)
  const saved = () => JSON.parse(files.get('/work/shop/.codeblocks/map.json') ?? '{}') as FeatureMap

  // A newer version on GitHub is announced, with the command to get it. The
  // check runs beside the session's start, so the pane is drawn again first.
  await refresh()
  expect(await ui.find({ type: 'Text', text: /Version 0\.9\.0 is out/ })).toBeDefined()
  expect(await ui.find({ key: 'copy-update' })).toBeDefined()

  // An edit by Claude marks the feature as changed, on its button and at the top.
  await $.tool.call({ tool: 'Edit', file_path: '/work/shop/src/cart/store.ts', old_string: 'a', new_string: 'b' })
  expect(await ui.find({ type: 'Text', text: /^changed · 1 file$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Since you last looked: 1 feature changed/ })).toBeDefined()

  // A file in a folder the map knows joins that feature; a new folder is a new feature.
  listing = [...listing, 'src/cart/coupon.ts', 'src/payments/charge.ts']
  await refresh()
  expect(saved().blocks.find(b => b.id === 'cart')?.files).toEqual(['src/cart/store.ts', 'src/cart/coupon.ts'])
  const fresh = saved().blocks.find(b => b.id === 'new-src-payments')
  expect(fresh?.name).toBe('Payments')
  expect(fresh?.isNew).toBe(true)
  expect(await ui.find({ key: 'block:new-src-payments' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /2 features changed · 1 new/ })).toBeDefined()

  // A file that is gone leaves the map, and a feature with nothing left goes with it.
  listing = listing.filter(f => f !== 'src/mail/send.ts')
  await refresh()
  expect(saved().blocks.some(b => b.id === 'mail')).toBe(false)
  expect(saved().edges.map(e => `${e.from}>${e.to}`)).toEqual(['cart>core'])

  // "Mark as seen" clears the tag.
  await ui.press({ key: 'block:cart' })
  expect(await ui.find({ key: 'sec:changes' })).toBeDefined()
  await ui.press({ key: 'seen' })
  expect(saved().blocks.find(b => b.id === 'cart')?.changed).toBeUndefined()
  await ui.press({ key: 'block:cart' })

  // Stop ends one test: its tools are refused, its report dropped, nothing recorded.
  await ui.press({ key: 'test:cart' })
  expect(spawned).toBe(1)
  await ui.press({ key: 'stop:cart' })
  expect(await ui.find({ key: 'stop:cart' })).toBeUndefined()
  expect(await ui.find({ key: 'test:cart' })).toBeDefined()
  const refused = await $.tool.check({ tool: 'Bash', input: { command: 'npm test' }, agentId: 'agent-1' })
  expect(refused.decision).toBe('deny')
  const late = await $.tool.run({
    tool: 'mcp__codeblocks-pane__update_blocks',
    tool_use_id: 'toolu_9',
    agentId: 'agent-1',
    updates: [{ block: 'cart', status: 'working', note: 'too late' }],
  })
  expect(String(late.result)).toContain('stopped by the user')
  expect(saved().blocks.find(b => b.id === 'cart')?.status).toBeUndefined()
  const dropped = await $.agent.report({ agentId: 'agent-1', subagentType: 'general-purpose', provider: { plugin: 'engine', tier: 'core' } as never, status: 'stopped', text: '' })
  expect(dropped.consumed).toBeDefined()
  expect(spawned).toBe(1)
  await ui.unmount()
})

test('lines are counted as a diff counts them, and said with a sign and a word', () => {
  // A new file is all added lines; a trailing newline is not a line.
  expect(lineDelta(null, 'a\nb\nc\n')).toEqual({ added: 3, removed: 0 })
  expect(lineDelta(null, '')).toEqual({ added: 0, removed: 0 })
  // A changed line is one out and one in; untouched lines around it count for nothing.
  expect(lineDelta('a\nb\nc\n', 'a\nB\nc\n')).toEqual({ added: 1, removed: 1 })
  expect(lineDelta('a\nb\nc\n', 'a\nb\nx\ny\nc\n')).toEqual({ added: 2, removed: 0 })
  expect(lineDelta('a\nb\nc\nd\n', 'a\nd\n')).toEqual({ added: 0, removed: 2 })
  // Lines kept in order between two edits are not counted, even with edits on both sides.
  expect(lineDelta('one\nkeep\ntwo\n', 'uno\nkeep\ndos\ntres\n')).toEqual({ added: 3, removed: 2 })
  expect(lineDelta('same\n', 'same\n')).toEqual({ added: 0, removed: 0 })

  expect(linesShown({ added: 12, removed: 3 })).toBe('+12 −3 lines')
  expect(linesShown({ added: 1, removed: 0 })).toBe('+1 line')
  expect(linesShown({ added: 0, removed: 4 })).toBe('−4 lines')
  expect(linesShown({ added: 0, removed: 0 })).toBe('')

  // Broken comes before anything else that is true of a feature; then new or changed.
  expect(paneGroup('broken', true)).toBe('broken')
  expect(paneGroup('untested', true)).toBe('fresh')
  expect(paneGroup('working', true)).toBe('fresh')
  expect(paneGroup('untested', false)).toBe('untested')
  expect(paneGroup('working', false)).toBe('working')
})

test('new and changed features lead the pane with their line counts, then Broken, Needs testing, and Working last', async ($, on) => {
  const FOUR: FeatureMap = {
    project: 'shop',
    blocks: [
      { id: 'cart', name: 'Cart', parent: null, files: ['src/cart/store.ts'], status: 'working', flags: [PASSED] },
      { id: 'mail', name: 'Mail', parent: null, files: ['src/mail/send.ts'] },
      { id: 'core', name: 'Core', parent: null, files: ['src/lib/db.ts'], status: 'working', flags: [PASSED] },
      { id: 'pay', name: 'Pay', parent: null, files: ['src/pay/charge.ts'], status: 'broken', statusNote: 'card declined in the test' },
    ],
    edges: [],
  }
  const files = new Map<string, string>([
    ['/work/shop/.codeblocks/map.json', JSON.stringify(FOUR)],
    ['/work/shop/src/cart/store.ts', 'export const total = 0\nexport const items = []\n'],
    ['/work/shop/src/pay/charge.ts', 'export const charge = () => 1\n'],
  ])
  let listing = ['src/cart/store.ts', 'src/mail/send.ts', 'src/lib/db.ts', 'src/pay/charge.ts']
  mock.clock(on)
  on('fs.stat', () => ({ value: { kind: 'file' as const, size: 1, mtimeMs: 1, isLink: false } }))
  on('command.register', () => ({ value: { command: 'codeblocks' } }))
  on('command.run', () => ({ text: '' }))
  on('tool.register', () => ({ value: { tool: 'mcp__codeblocks-pane__update_blocks' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.root', () => ({ value: '/work/shop' }))
  on('process.run', () => ({
    value: { exitCode: 0, stdout: listing.join('\n'), stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  }))
  on('fs.exists', (_, e) => ({ value: files.has(e.path) }))
  on('fs.read', (_, e) => {
    const text = files.get(e.path)
    if (text === undefined) throw new Error('missing')

    return { value: text }
  })
  on('fs.write', (_, e) => { files.set(e.path, e.text); return { value: undefined } })
  openAll(on)
  on('store.set', () => ({ value: undefined as never }))
  on('http.fetch', () => ({ value: { status: 404, ok: false, headers: {}, text: '' } }))
  // The edit tools really change the file, as they do in a session.
  on('tool.call', (_, e) => {
    const call = e as unknown as { tool: string; file_path?: string; content?: string; old_string?: string; new_string?: string }
    if (call.tool === 'Write' && call.file_path) files.set(call.file_path, call.content ?? '')
    if (call.tool === 'Edit' && call.file_path) {
      files.set(call.file_path, (files.get(call.file_path) ?? '').replace(call.old_string ?? '', call.new_string ?? ''))
    }

    return { result: {} }
  })
  on('tool.check', () => ({ decision: 'allow' as const }))
  on('turn.complete', () => ({ text: '' }))

  await $.session.start({ cwd: '/work/shop', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const refresh = () => $.command.run({ command: 'codeblocks', args: '', origin: { kind: 'composer' } } as never)
  const saved = () => JSON.parse(files.get('/work/shop/.codeblocks/map.json') ?? '{}') as FeatureMap
  // The group headings, top to bottom, each with what follows its name.
  const groups = async () =>
    (await ui.findAll({ type: 'Text' }))
      .map(t => t.text)
      .filter(t => /^● (New and changed|Broken|Needs testing|Working) /.test(t))
      .map(t => t.replace(/^● /, ''))

  // With nothing changed the first group is there and says so; Working is last.
  expect(await groups()).toEqual([
    'New and changed · 0 features',
    'Broken · 1 feature',
    'Needs testing · 1 feature',
    'Working · 2 features',
  ])
  expect(await ui.find({ type: 'Text', text: 'Nothing new or changed since you last looked.' })).toBeDefined()

  // An edit moves the feature to the first group, with the lines it took.
  await $.tool.call({
    tool: 'Edit',
    file_path: '/work/shop/src/cart/store.ts',
    old_string: 'export const total = 0\n',
    new_string: 'export const total = 1\nexport const tax = 0.2\n',
  })
  expect(await groups()).toEqual([
    'New and changed · 1 feature · +2 −1 lines',
    'Broken · 1 feature',
    'Needs testing · 1 feature',
    'Working · 1 feature',
  ])
  expect(saved().blocks.find(b => b.id === 'cart')?.lines).toEqual({ 'src/cart/store.ts': { added: 2, removed: 1 } })
  expect(await ui.find({ type: 'Text', text: '+2 −1 lines' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Since you last looked: 1 feature changed · \+2 −1 lines/ })).toBeDefined()
  // It was green and is now untested, so it can be tested from where it sits.
  expect(await ui.find({ key: 'test:cart' })).toBeDefined()

  // A second edit to the same file adds to its count; a new file is all added lines.
  await $.tool.call({
    tool: 'Edit',
    file_path: '/work/shop/src/cart/store.ts',
    old_string: 'export const items = []\n',
    new_string: '',
  })
  await $.tool.call({ tool: 'Write', file_path: '/work/shop/src/cart/coupon.ts', content: 'export const code = "X"\nexport const off = 5\nexport const max = 1\n' })
  expect((await groups())[0]).toBe('New and changed · 1 feature · +5 −2 lines')
  expect(saved().blocks.find(b => b.id === 'cart')?.lines).toEqual({
    'src/cart/store.ts': { added: 2, removed: 2 },
    'src/cart/coupon.ts': { added: 3, removed: 0 },
  })

  // A broken feature stays under Broken when it is edited: it shows its lines there.
  await $.tool.call({ tool: 'Edit', file_path: '/work/shop/src/pay/charge.ts', old_string: '=> 1', new_string: '=> 2' })
  expect((await groups()).slice(0, 2)).toEqual(['New and changed · 1 feature · +5 −2 lines', 'Broken · 1 feature'])
  expect(await ui.find({ type: 'Text', text: '+1 −1 lines' })).toBeDefined()

  // A file that appears on disk, made by something other than Claude's edit tools, is counted whole.
  files.set('/work/shop/src/search/index.ts', 'export const find = () => []\nexport const rank = () => 0\n')
  listing = [...listing, 'src/cart/coupon.ts', 'src/search/index.ts']
  await refresh()
  expect(saved().blocks.find(b => b.id === 'new-src-search')?.lines).toEqual({ 'src/search/index.ts': { added: 2, removed: 0 } })
  expect((await groups())[0]).toBe('New and changed · 2 features · +7 −2 lines')

  // The details list each file with its count first.
  await ui.press({ key: 'block:cart' })
  // The line of the index says how much changed; behind it, each file.
  expect(await ui.find({ type: 'Text', text: /^(new · )?2 files · \+5 −2 lines$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '+3  src/cart/coupon.ts' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '+2 −2  src/cart/store.ts' })).toBeDefined()

  // "Mark as seen" clears the counts and the feature goes back to its status group.
  await ui.press({ key: 'seen' })
  expect(saved().blocks.find(b => b.id === 'cart')?.lines).toBeUndefined()
  expect(await groups()).toEqual([
    'New and changed · 1 feature · +2 lines',
    'Broken · 1 feature',
    'Needs testing · 2 features',
    'Working · 1 feature',
  ])
  await ui.unmount()
})

test('a command is shown by what it runs: no leading change of folder, no project path, cut to a line', () => {
  const root = '/work/my shop'
  expect(commandShown('cd "/work/my shop" && npm test', root)).toBe('npm test')
  expect(commandShown("cd '/work/my shop/api' ; cd jobs && pytest -q", root)).toBe('pytest -q')
  expect(commandShown('cd /tmp\\ dir && make', root)).toBe('make')
  expect(commandShown('npx tsc -p "/work/my shop/tsconfig.json"\n  --noEmit', root)).toBe('npx tsc -p "tsconfig.json" --noEmit')
  expect(commandShown('ls "/work/my shop"', root)).toBe('ls "."')
  // A command that only changes folder is shown as it is.
  expect(commandShown('cd api', root)).toBe('cd api')
  const long = commandShown('npx vitest run src/cart/store.test.ts src/cart/total.test.ts --reporter=dot', root)
  expect(long.length).toBe(40)
  expect(long.endsWith('…')).toBe(true)
})

test('errors in printed output are pinned to the project file they point at', () => {
  const files = ['src/cart/store.ts', 'src/cart/store.test.ts', 'src/lib/db.ts', 'api/jobs/mail.py']
  const root = '/work/shop'

  // A compiler: the error and the file share a line.
  const tsc = findFaults(
    "src/cart/store.ts(12,5): error TS2322: Type 'string' is not assignable to type 'number'.\nFound 1 error.",
    files, root,
  )
  expect(tsc.map(f => [f.file, f.line])).toEqual([['src/cart/store.ts', 12]])
  expect(tsc[0]?.text).toMatch(/error TS2322/)

  // A JavaScript stack: the frame under the message, by its full path. The
  // test file is named too, but the code it ran is the lead.
  const stack = findFaults(
    [
      'src/cart/store.test.ts:',
      "TypeError: undefined is not an object (evaluating 'cart.items')",
      '      at total (/work/shop/src/cart/store.ts:31:14)',
      '      at <anonymous> (/work/shop/src/cart/store.test.ts:9:10)',
      '(fail) total adds up',
    ].join('\n'),
    files, root,
  )
  expect(stack.map(f => [f.file, f.line])).toEqual([['src/cart/store.ts', 31]])
  expect(stack[0]?.excerpt).toMatch(/at total/)

  // A Python traceback: the frame above the message.
  const py = findFaults(
    [
      'Traceback (most recent call last):',
      '  File "/work/shop/api/jobs/mail.py", line 7, in send',
      '    raise ValueError("no recipient")',
      'ValueError: no recipient',
    ].join('\n'),
    files, root,
  )
  expect(py.map(f => [f.file, f.line])).toEqual([['api/jobs/mail.py', 7]])
  // The error is the line after the frames, not the code a frame quotes.
  expect(py[0]?.text).toBe('ValueError: no recipient')

  // Quoted code that names an error (a comment, a raise) is never the report,
  // and the innermost frame is the place.
  const deep = findFaults(
    [
      'Traceback (most recent call last):',
      '  File "/work/shop/api/jobs/mail.py", line 12, in <module>',
      '    print(split(100, 0))  # deliberate ZeroDivisionError',
      '  File "/work/shop/api/jobs/mail.py", line 5, in split',
      '    return total / people',
      'ZeroDivisionError: division by zero',
    ].join('\n'),
    files, root,
  )
  expect(deep.map(f => [f.file, f.line, f.text])).toEqual([['api/jobs/mail.py', 5, 'ZeroDivisionError: division by zero']])

  // A numbered code frame is quoted code too.
  const frame = findFaults(
    [
      'Error: no database',
      ' ❯ src/lib/db.ts:3:9',
      '      2|  export function connect() {',
      "      3|    throw new TypeError('Error: unreachable')",
      '      4|  }',
    ].join('\n'),
    files, root,
  )
  expect(frame.map(f => [f.file, f.line, f.text])).toEqual([['src/lib/db.ts', 3, 'Error: no database']])

  // A tool run from a sub-folder prints paths from there: one file ends so.
  expect(findFaults('jobs/mail.py:3: error: Name "x" is not defined', files, root).map(f => f.file)).toEqual(['api/jobs/mail.py'])

  // A longer path that only ends like a project file is someone else's.
  expect(findFaults('Error: boom\n    at f (/work/other/src/lib/db.ts:1:1)', files, root)).toEqual([])
  // An error that names no project file belongs to no feature.
  expect(findFaults('Error: connect ECONNREFUSED 127.0.0.1:5432', files, root)).toEqual([])
  // Prose about errors is not an error report.
  expect(findFaults('please add error handling to src/cart/store.ts', files, root, 'typed')).toEqual([])
  expect(findFaults('src/lib/db.ts: there is an error in here somewhere', files, root, 'typed')).toEqual([])
  // A search result is code, not a report.
  expect(findFaults("src/lib/db.ts:3:  throw new Error('Error: no database')", files, root, 'quiet')).toEqual([])
  // Output that quotes an error (a saved file, a log) is not that error again.
  const QUOTED = ' "text": "src/cart/store.ts(12,5): error TS2322: wrong type",\n "excerpt": "Exit code 1\\nsrc/cart/store.ts(12,5): error TS2322: wrong type",'
  expect(findFaults(QUOTED, files, root, 'quiet')).toEqual([])
  // A command that exited fine but printed a real report (a pipe hid the exit code) still counts.
  expect(findFaults('E   ValueError: no recipient\napi/jobs/mail.py:7: ValueError', files, root, 'quiet').map(f => f.file)).toEqual(['api/jobs/mail.py'])
  // A compiler that never says "error": the place and a message, from a command that failed.
  expect(findFaults('# shop/api\n./src/lib/db.ts:5:2: undefined: connect', files, root).map(f => [f.file, f.line])).toEqual([['src/lib/db.ts', 5]])
  expect(findFaults('src/lib/db.ts:5:2: warning: unused variable', files, root)).toEqual([])
})

test('a failing command moves the feature it names to Broken with the error on it, and a passing run clears it', async ($, on) => {
  const TWO: FeatureMap = {
    project: 'shop',
    blocks: [
      { id: 'cart', name: 'Cart', parent: null, summary: 'The basket.', files: ['src/cart/store.ts'], status: 'working', flags: [PASSED] },
      { id: 'mail', name: 'Mail', parent: null, files: ['src/mail/send.ts'], status: 'working', flags: [PASSED] },
      { id: 'core', name: 'Core', parent: null, files: ['src/lib/db.ts'], status: 'working', flags: [PASSED] },
    ],
    edges: [],
  }
  const files = new Map<string, string>([['/work/shop/.codeblocks/map.json', JSON.stringify(TWO)]])
  const prompts: { text: string; context: string }[] = []
  const toasts: string[] = []
  let answer: Record<string, unknown> = { result: {} }
  mock.clock(on)
  on('fs.stat', () => ({ value: { kind: 'file' as const, size: 1, mtimeMs: 1, isLink: false } }))
  on('command.register', () => ({ value: { command: 'codeblocks' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__codeblocks-pane__update_blocks' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', (_, e) => { toasts.push(String((e as { text?: unknown }).text ?? '')); return { value: undefined } })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.root', () => ({ value: '/work/shop' }))
  on('process.run', () => ({
    value: { exitCode: 0, stdout: 'src/cart/store.ts\nsrc/mail/send.ts\nsrc/lib/db.ts', stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  }))
  on('fs.exists', (_, e) => ({ value: files.has(e.path) }))
  on('fs.read', (_, e) => {
    const text = files.get(e.path)
    if (text === undefined) throw new Error('missing')

    return { value: text }
  })
  on('fs.write', (_, e) => { files.set(e.path, e.text); return { value: undefined } })
  openAll(on)
  on('store.set', () => ({ value: undefined as never }))
  on('http.fetch', () => { throw new Error('offline') })
  on('prompt.submit', (_, e) => { prompts.push({ text: e.text, context: (e.context ?? []).join('\n') }); return { text: e.text } })
  on('tool.call', () => answer as never)
  on('tool.check', () => ({ decision: 'allow' as const }))

  await $.session.start({ cwd: '/work/shop', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const saved = () => JSON.parse(files.get('/work/shop/.codeblocks/map.json') ?? '{}') as FeatureMap
  const block = (id: string) => saved().blocks.find(b => b.id === id)
  const log = () => JSON.parse(files.get('/work/shop/.codeblocks/log.json') ?? '{}') as Record<string, { kind: string; text: string }[]>
  const FAILED =
    "Exit code 1\nTypeError: undefined is not an object (evaluating 'cart.items')\n      at total (/work/shop/src/cart/store.ts:31:14)\n 0 pass\n 1 fail"

  // The command fails and its output names a file of Cart.
  answer = { isError: true, result: FAILED, text: FAILED }
  const ran = await $.tool.call({ tool: 'Bash', command: 'bun test   2>&1 | tail -20' })
  expect(block('cart')?.status).toBe('broken')
  expect(block('cart')?.error?.file).toBe('src/cart/store.ts')
  expect(block('cart')?.error?.line).toBe(31)
  expect(block('cart')?.error?.command).toBe('bun test')
  expect(block('mail')?.status).toBe('working')
  // Claude is told, beside the command's result.
  expect((ran.context ?? []).join('\n')).toMatch(/marked the feature "Cart" broken/)
  expect(toasts.join('\n')).toMatch(/caught an error in Cart/)
  expect(log().cart?.at(-1)?.kind).toBe('error')

  // The error is on the feature's button, with a way to have it fixed.
  expect(await ui.find({ type: 'Text', text: /^Error · TypeError: undefined is not an object/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /1 error caught/ })).toBeDefined()
  await ui.press({ key: 'fix:cart' })
  expect(prompts.at(-1)?.text).toMatch(/^Fix the error CodeBlocks caught in the feature "Cart"/)
  expect(prompts.at(-1)?.text).toMatch(/src\/cart\/store\.ts:31/)
  expect(prompts.at(-1)?.text).toMatch(/`bun test`/)
  // That prompt quotes the error; it is not caught as a second one.
  expect(block('cart')?.error?.from).toBe('command')

  // Its details show where it failed and the lines around it.
  await ui.press({ key: 'block:cart' })
  expect(await ui.find({ type: 'Text', text: /^ERROR CAUGHT$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /at total/ })).toBeDefined()
  expect(await ui.find({ key: 'dismiss-error:cart' })).toBeDefined()

  // The same failure again is not logged twice.
  const before = log().cart?.length
  await $.tool.call({ tool: 'Bash', command: 'bun test 2>&1 | tail -20' })
  expect(log().cart?.length).toBe(before)

  // A run that still reports failures clears nothing, whatever its exit code.
  answer = { result: { stdout: ' 4 pass\n 1 fail', stderr: '' }, text: ' 4 pass\n 1 fail' }
  await $.tool.call({ tool: 'Bash', command: 'bun test | tail -3' })
  expect(block('cart')?.status).toBe('broken')

  // The command passes: Cart leaves Broken, and waits for a real test.
  answer = { result: { stdout: ' 5 pass\n 0 fail', stderr: '' }, text: ' 5 pass\n 0 fail' }
  const passed = await $.tool.call({ tool: 'Bash', command: 'bun test' })
  expect(block('cart')?.status).toBe('untested')
  expect(block('cart')?.error).toBeUndefined()
  expect((passed.context ?? []).join('\n')).toMatch(/"Cart" no longer fails here/)

  // A piped command hides its exit code: the error in its output still counts.
  const MASKED = 'src/mail/send.ts(4,1): error TS2304: Cannot find name "smtp".'
  answer = { result: { stdout: MASKED, stderr: '' }, text: MASKED }
  await $.tool.call({ tool: 'Bash', command: 'npx tsc --noEmit | tail -5' })
  expect(block('mail')?.status).toBe('broken')
  expect(block('mail')?.error?.line).toBe(4)
  // Dismiss puts it back to needing a test.
  await ui.press({ key: 'block:mail' })
  await ui.press({ key: 'dismiss-error:mail' })
  expect(block('mail')?.status).toBe('untested')
  expect(block('mail')?.error).toBeUndefined()

  // Looking at files is not running them: a search that prints "Error:" marks nothing.
  answer = { result: { stdout: "src/lib/db.ts:3:  throw new Error('Error: no database')", stderr: '' }, text: "src/lib/db.ts:3:  throw new Error('Error: no database')", isReadOnly: true }
  await $.tool.call({ tool: 'Bash', command: 'grep -n Error: src/lib/db.ts' })
  expect(block('core')?.status).toBe('working')

  // An error pasted into a message marks its feature too, and Claude is told.
  await $.prompt.submit({
    text: 'the app crashes on start:\nError: no database\n    at connect (/work/shop/src/lib/db.ts:3:9)',
    wait: true,
    origin: { kind: 'composer' },
  })
  expect(block('core')?.status).toBe('broken')
  expect(block('core')?.error?.from).toBe('you')
  expect(prompts.at(-1)?.context).toMatch(/points at the feature "Core"/)
  // A verdict replaces the caught error.
  await $.tool.run({ tool: 'mcp__codeblocks-pane__update_blocks', tool_use_id: 't1', updates: [{ block: 'core', status: 'untested', note: 'started the app, it connects' }] } as never)
  expect(block('core')?.status).toBe('untested')
  expect(block('core')?.error).toBeUndefined()
})
