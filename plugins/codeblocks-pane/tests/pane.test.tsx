import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import type { FeatureMap } from '../types'
import { computeLevel, featureIndex, indexMap, statusOf, tally } from '../hooks/graph'
import { assemble, draftsFromFolders, parseDrafts } from '../hooks/mapping'
import { analyze, readAliases } from '../hooks/scan'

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
    { id: 'auth.login', name: 'Login', parent: 'auth', summary: 'Login form.', files: ['src/auth/login.tsx'], entrypoints: ['POST /api/login'], status: 'working' },
    { id: 'auth.session', name: 'Session', parent: 'auth', files: ['src/auth/session.ts'] },
    { id: 'cart', name: 'Cart', parent: null, summary: 'The basket.', files: ['src/cart/store.ts'], status: 'broken' },
    { id: 'core', name: 'Core', parent: null, files: ['src/lib/db.ts', 'src/lib/ui.tsx'], status: 'working' },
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

  await ui.press({ key: 'status:working' })
  expect(await ui.find({ type: 'Text', text: /You: Marked working/ })).toBeDefined()
  const saved = JSON.parse(written.get('/work/shop/.codeblocks/map.json') ?? '{}') as FeatureMap
  expect(saved.blocks.find(b => b.id === 'cart')?.status).toBe('working')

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
