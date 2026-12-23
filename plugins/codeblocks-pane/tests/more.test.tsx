import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import type { FeatureMap } from '../types'
import { buildReport, checksTally, checkWord, dayLabel, dayOf, dependentsOf, parseNumstat } from '../hooks/graph'
import { copiesIn, growthOf, stubsIn, unusedFiles } from '../hooks/leftovers'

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

const ROOT = '/work/shop'

// A shop: the cart and the mail both rely on the core.
const SHOP: FeatureMap = {
  project: 'shop',
  blocks: [
    { id: 'cart', name: 'Cart', parent: null, files: ['src/cart/store.ts'], status: 'working' },
    { id: 'mail', name: 'Mail', parent: null, files: ['src/mail/send.ts'] },
    { id: 'core', name: 'Core', parent: null, files: ['src/lib/db.ts'], status: 'working' },
  ],
  edges: [{ from: 'cart', to: 'core', weight: 1 }, { from: 'mail', to: 'core', weight: 1 }],
}

type Shell = (command: string) => { exitCode: number; stdout?: string; stderr?: string }

// The engine around the plugin: files in a map, edit tools that really change
// them, a shell whose answers the test decides, a store that keeps what it is given.
function rig(on: On, map: FeatureMap, more: Record<string, string> = {}) {
  const files = new Map<string, string>([
    [`${ROOT}/.codeblocks/map.json`, JSON.stringify(map)],
    ...map.blocks.flatMap(b => b.files.map(f => [`${ROOT}/${f}`, `// ${f}\nexport const a = 1\n`] as [string, string])),
    ...Object.entries(more).map(([f, text]) => [`${ROOT}/${f}`, text] as [string, string]),
  ])
  const world = {
    files,
    listing: map.blocks.flatMap(b => b.files),
    shell: (() => ({ exitCode: 0 })) as Shell,
    ran: [] as string[],
    // No git unless the test gives the project a tree: the snapshot fails, as outside a repository.
    tree: '',
    diff: (_from: string, _to: string): string => '',
    store: new Map<string, unknown>(),
    prompts: [] as string[],
    answer: '' as string,
    asked: [] as { system?: string; prompt: string }[],
  }
  mock.clock(on)
  on('fs.stat', () => ({ value: { kind: 'file' as const, size: 1, mtimeMs: 1, isLink: false } }))
  on('command.register', () => ({ value: { command: 'codeblocks' } }))
  on('command.run', () => ({ text: '' }))
  on('tool.register', () => ({ value: { tool: 'mcp__codeblocks-pane__update_blocks' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.copy', () => ({ value: { isCopied: true } as never }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.root', () => ({ value: ROOT }))
  on('process.run', (_, e) => {
    const argv = (e as unknown as { argv: string[] }).argv
    if (argv[0] === 'sh' && (argv[2] ?? '').includes('git write-tree')) {
      return { value: { exitCode: world.tree === '' ? 128 : 0, stdout: `${world.tree}\n`, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    }
    if (argv[0] === 'sh') {
      world.ran.push(argv[2] ?? '')
      const out = world.shell(argv[2] ?? '')

      return { value: { exitCode: out.exitCode, stdout: out.stdout ?? '', stderr: out.stderr ?? '', isStdoutTruncated: false, isStderrTruncated: false } }
    }
    if (argv[0] === 'git' && argv[1] === 'diff') {
      return { value: { exitCode: 0, stdout: world.diff(argv[5] ?? '', argv[6] ?? ''), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    }

    return { value: { exitCode: 0, stdout: world.listing.join('\n'), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('fs.exists', (_, e) => ({ value: files.has(e.path) }))
  on('fs.read', (_, e) => {
    const text = files.get(e.path)
    if (text === undefined) throw new Error('missing')

    return { value: text }
  })
  on('fs.write', (_, e) => { files.set(e.path, e.text); return { value: undefined } })
  on('store.get', (_, e) => ({ value: world.store.get((e as unknown as { key: string }).key) as never }))
  on('store.set', (_, e) => {
    const set = e as unknown as { key: string; value: unknown }
    world.store.set(set.key, set.value)

    return { value: undefined as never }
  })
  on('http.fetch', () => ({ value: { status: 404, ok: false, headers: {}, text: '' } }))
  on('model.complete', (_, e) => {
    world.asked.push({ system: e.system, prompt: e.prompt })

    return { value: (world.answer === '' ? { isAnswered: false, reason: 'aborted' } : { isAnswered: true, text: world.answer }) as never }
  })
  on('session.model', () => ({ value: 'test-model' }))
  on('prompt.submit', (_, e) => { world.prompts.push(e.text); return { text: e.text } })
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

  return world
}

// The work at the end of a turn runs beside the turn. Draw the pane again
// until what it should leave is there (or give up, and let the check fail).
async function until(settle: () => Promise<unknown>, isThere: () => boolean): Promise<void> {
  for (let i = 0; i < 40 && !isThere(); i++) await settle()
}

test('what relies on a changed feature: found from the imports between features', () => {
  expect(dependentsOf(SHOP, ['core']).sort()).toEqual(['cart', 'mail'])
  expect(dependentsOf(SHOP, ['cart'])).toEqual([])
  // A feature that changed itself is not its own dependent.
  expect(dependentsOf(SHOP, ['core', 'cart'])).toEqual(['mail'])
})

test('ripple: a green feature that relies on an edited one says it may be affected, until it is tested again', async ($, on) => {
  const world = rig(on, SHOP)
  await $.session.start({ cwd: ROOT, surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const saved = () => JSON.parse(world.files.get(`${ROOT}/.codeblocks/map.json`) ?? '{}') as FeatureMap

  await $.tool.call({ tool: 'Edit', file_path: `${ROOT}/src/lib/db.ts`, old_string: 'a = 1', new_string: 'a = 2' })
  // Cart was green and relies on Core: it is warned. Mail was never tested: it needs a test anyway.
  expect(await ui.find({ type: 'Text', text: 'may be affected by Core' })).toBeDefined()
  expect(saved().blocks.find(b => b.id === 'cart')?.ripple).toEqual(['core'])
  expect(saved().blocks.find(b => b.id === 'mail')?.ripple).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /1 working feature may be affected by these changes/ })).toBeDefined()
  expect(await ui.find({ key: 'retest:cart' })).toBeDefined()
  expect(await ui.find({ key: 'retest-affected' })).toBeDefined()

  // A verdict on Cart, given after the change, answers the warning.
  await $.tool.run({
    tool: 'mcp__codeblocks-pane__update_blocks',
    tool_use_id: 'toolu_1',
    updates: [{ block: 'cart', status: 'working', note: 'ran the cart tests again' }],
  })
  expect(saved().blocks.find(b => b.id === 'cart')?.ripple).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: 'may be affected by Core' })).toBeUndefined()
  await ui.unmount()
})

test('checklist: every check must pass before Claude can call a feature working, and an edit unchecks them', async ($, on) => {
  expect(checksTally([{ text: 'a', state: 'passed' }, { text: 'b', state: 'passed', stale: true }, { text: 'c', state: 'failed' }, { text: 'd' }]))
    .toEqual({ total: 4, passed: 1, failed: 1 })
  expect(checkWord({ text: 'b', state: 'passed', stale: true })).toBe('not checked')

  const world = rig(on, { ...SHOP, blocks: SHOP.blocks.map(b => (b.id === 'cart' ? { ...b, status: 'untested' as const } : b)) })
  await $.session.start({ cwd: ROOT, surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const cart = () => (JSON.parse(world.files.get(`${ROOT}/.codeblocks/map.json`) ?? '{}') as FeatureMap).blocks.find(b => b.id === 'cart')
  const tell = (update: Record<string, unknown>) =>
    $.tool.run({ tool: 'mcp__codeblocks-pane__update_blocks', tool_use_id: 'toolu_x', updates: [{ block: 'cart', ...update }] })

  // The button asks Claude for a checklist; Claude saves it with the tool.
  await ui.press({ key: 'block:cart' })
  await ui.press({ key: 'write-checks' })
  expect(world.prompts[0]).toContain('Write the checklist for the feature "Cart" (`cart`)')
  const wrote = await tell({ checks: ['Adding an item raises the total', 'An empty cart totals zero', 'A coupon lowers the total'] })
  expect(String(wrote.result)).toContain('checklist saved (3 checks)')
  expect(await ui.find({ type: 'Text', text: /CHECKLIST · 0 of 3 passed/ })).toBeDefined()

  // Calling it working with nothing checked is refused: it stays yellow.
  const early = await tell({ status: 'working', note: 'looks right' })
  expect(String(early.result)).toContain('not working: its checklist has 3 checks and 0 passed')
  expect(cart()?.status).toBe('untested')

  // One check failed: the feature is broken, whatever the status asked for.
  await tell({ status: 'working', checked: [{ check: 1, passed: true }, { check: 2, passed: true }, { check: 3, passed: false, note: 'coupon ignored' }] })
  expect(cart()?.status).toBe('broken')
  expect(cart()?.statusNote).toContain('2 of 3 checks passed')

  // All three passed: green, and the button says so.
  const done = await tell({ status: 'working', note: 'npm test -- cart', checked: [{ check: 3, passed: true, note: 'coupon test passes' }] })
  expect(String(done.result)).toContain('Cart: marked working.')
  expect(cart()?.status).toBe('working')
  expect(await ui.find({ type: 'Text', text: /3\/3 checks/ })).toBeDefined()

  // An edit makes the results old: they no longer count.
  await $.tool.call({ tool: 'Edit', file_path: `${ROOT}/src/cart/store.ts`, old_string: 'a = 1', new_string: 'a = 3' })
  expect(await ui.find({ type: 'Text', text: /0\/3 checks/ })).toBeDefined()
  expect(cart()?.checks?.every(c => c.stale === true)).toBe(true)

  // Rewriting the checklist keeps the result of a check whose words did not change.
  await tell({ checks: ['Adding an item raises the total', 'A coupon cannot make the total negative'] })
  expect(cart()?.checks?.map(c => c.state)).toEqual(['passed', undefined])
  await ui.unmount()
})

test('quick check: the command that proved a feature runs again by itself when a turn changes it or what it relies on', async ($, on) => {
  const world = rig(on, SHOP)
  await $.session.start({ cwd: ROOT, surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const block = (id: string) => (JSON.parse(world.files.get(`${ROOT}/.codeblocks/map.json`) ?? '{}') as FeatureMap).blocks.find(b => b.id === id)
  const endTurn = () => $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' } as never)
  const settle = () => $.command.run({ command: 'codeblocks', args: '', origin: { kind: 'composer' } } as never)

  // A test records the command that showed each feature works. It is kept, and allowed on this computer.
  await $.tool.run({
    tool: 'mcp__codeblocks-pane__update_blocks',
    tool_use_id: 'toolu_1',
    // `command` is new: the tool's types are laid out again when the plugin next loads.
    updates: [
      { block: 'cart', status: 'working', note: 'cart tests pass', command: 'npm test -- cart' },
      { block: 'core', status: 'working', note: 'db tests pass', command: 'npm test -- db' },
    ] as never,
  })
  expect(block('cart')?.proof?.command).toBe('npm test -- cart')
  expect(JSON.parse(String(world.store.get('trusted')))).toEqual([`${ROOT}\nnpm test -- cart`, `${ROOT}\nnpm test -- db`])

  // A turn edits Core. At its end Core's command runs, and Cart's too, because Cart relies on Core.
  await $.tool.call({ tool: 'Edit', file_path: `${ROOT}/src/lib/db.ts`, old_string: 'a = 1', new_string: 'a = 2' })
  await settle()
  expect(block('core')?.status).toBe('untested')
  await endTurn()
  await until(settle, () => world.ran.length === 2 && block('core')?.status === 'working')
  expect(world.ran.sort()).toEqual(['npm test -- cart', 'npm test -- db'])
  expect(block('core')?.status).toBe('working')
  expect(block('core')?.statusNote).toBe('quick check passed: npm test -- db')
  expect(block('cart')?.ripple).toBeUndefined()

  // The next turn breaks Core: its command fails and names the file, so Core is red with the error on it.
  world.ran.length = 0
  world.shell = command =>
    command.includes('db')
      ? { exitCode: 1, stdout: 'src/lib/db.ts(3,1): error TS2322: Type string is not assignable to type number.' }
      : { exitCode: 0 }
  await $.tool.call({ tool: 'Edit', file_path: `${ROOT}/src/lib/db.ts`, old_string: 'a = 2', new_string: 'a = "2"' })
  await settle()
  await endTurn()
  await until(settle, () => block('core')?.status === 'broken')
  expect(block('core')?.status).toBe('broken')
  expect(block('core')?.error?.text).toContain('error TS2322')
  expect(block('cart')?.status).toBe('working')

  // A turn that edits nothing runs nothing.
  world.ran.length = 0
  await endTurn()
  for (let i = 0; i < 10; i++) await settle()
  expect(world.ran).toEqual([])

  // A command that arrived with the map, and was never allowed here, does not run by itself.
  world.store.set('trusted', '[]')
  await $.session.start({ cwd: ROOT, surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'Edit', file_path: `${ROOT}/src/cart/store.ts`, old_string: 'a = 1', new_string: 'a = 5' })
  await settle()
  await endTurn()
  for (let i = 0; i < 10; i++) await settle()
  expect(world.ran).toEqual([])
  // Pressing "Check now" runs it once; "Let it run by itself" allows it from then on.
  await ui.press({ key: 'block:cart' })
  expect(await ui.find({ type: 'Text', text: /It runs by itself only once you allow it on this computer/ })).toBeDefined()
  await ui.press({ key: 'quick' })
  await until(settle, () => block('cart')?.status === 'working')
  expect(world.ran).toEqual(['npm test -- cart'])
  expect(block('cart')?.status).toBe('working')
  await ui.press({ key: 'trust' })
  expect(JSON.parse(String(world.store.get('trusted')))).toEqual([`${ROOT}\nnpm test -- cart`])
  await ui.unmount()
})

test('git: edits made by hand are counted too, with the lines a diff counts, and "seen" moves the starting point', async ($, on) => {
  expect([...parseNumstat('5\t2\tsrc/lib/db.ts\n-\t-\tlogo.png\nnot a numstat line\n0\t3\tsrc/a b.ts\n')]).toEqual([
    ['src/lib/db.ts', { added: 5, removed: 2 }],
    ['src/a b.ts', { added: 0, removed: 3 }],
  ])

  const T1 = '1'.repeat(40)
  const T2 = '2'.repeat(40)
  const world = rig(on, SHOP)
  world.tree = T1
  world.diff = (from, to) => (from === T1 && to === T2 ? '5\t2\tsrc/lib/db.ts\n' : '')
  await $.session.start({ cwd: ROOT, surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const saved = () => JSON.parse(world.files.get(`${ROOT}/.codeblocks/map.json`) ?? '{}') as FeatureMap
  const block = (id: string) => saved().blocks.find(b => b.id === id)
  const endTurn = () => $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' } as never)
  const settle = () => $.command.run({ command: 'codeblocks', args: '', origin: { kind: 'composer' } } as never)
  await until(settle, () => saved().base !== undefined)
  // The first look only records where the project stands.
  expect(saved().base).toBe(T1)
  expect(block('core')?.changed).toBeUndefined()

  // Someone edits Core by hand: no edit tool ran, but git sees it at the end of the turn.
  world.tree = T2
  await endTurn()
  await until(settle, () => block('core')?.status === 'untested')
  expect(block('core')?.changed).toEqual(['src/lib/db.ts'])
  expect(block('core')?.lines).toEqual({ 'src/lib/db.ts': { added: 5, removed: 2 } })
  // It was green: it needs a test again, and Cart, which relies on it, may be affected.
  expect(block('core')?.status).toBe('untested')
  expect(block('cart')?.ripple).toEqual(['core'])
  expect(await ui.find({ type: 'Text', text: /New and changed · 1 feature · \+5 −2 lines/ })).toBeDefined()

  // Marked as seen: from now it is measured from the project as it stands.
  await ui.press({ key: 'block:core' })
  await ui.press({ key: 'seen' })
  expect(block('core')?.base).toBe(T2)
  expect(block('core')?.changed).toBeUndefined()
  await endTurn()
  for (let i = 0; i < 10; i++) await settle()
  expect(block('core')?.changed).toBeUndefined()
  await ui.unmount()
})

test('what changed here: one press has Claude put a feature\'s changes into a few plain lines, kept until it changes again', async ($, on) => {
  const T1 = '1'.repeat(40)
  const T2 = '2'.repeat(40)
  const world = rig(on, SHOP)
  world.tree = T1
  world.diff = (from, to) =>
    from === T1 && to === T2 ? '4\t0\tsrc/cart/store.ts\n@@ -1 +1,5 @@\n+export const coupon = (total: number) => total - 5\n' : ''
  world.answer = '- Adds a coupon that takes 5 off the total.\n- Nothing stops the total going below zero.'
  await $.session.start({ cwd: ROOT, surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const settle = () => $.command.run({ command: 'codeblocks', args: '', origin: { kind: 'composer' } } as never)
  const cart = () => (JSON.parse(world.files.get(`${ROOT}/.codeblocks/map.json`) ?? '{}') as FeatureMap).blocks.find(b => b.id === 'cart')
  await until(settle, () => world.files.get(`${ROOT}/.codeblocks/map.json`)?.includes(T1) === true)

  world.tree = T2
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' } as never)
  await until(settle, () => cart()?.changed !== undefined)
  await ui.press({ key: 'block:cart' })
  await ui.press({ key: 'explain' })
  await until(settle, () => cart()?.changeNote !== undefined)
  // Claude was given the diff of this feature's files, with its name in front.
  expect(world.asked[0]?.prompt).toContain('Feature: Cart')
  expect(world.asked[0]?.prompt).toContain('+export const coupon')
  expect(world.asked[0]?.system).toContain('at most five short bullet lines')
  expect(cart()?.changeNote?.text).toContain('Nothing stops the total going below zero')
  expect(await ui.find({ key: 'explain', text: 'Explain again' })).toBeDefined()

  // Another edit makes the summary old: it goes.
  await $.tool.call({ tool: 'Edit', file_path: `${ROOT}/src/cart/store.ts`, old_string: 'a = 1', new_string: 'a = 9' })
  await until(settle, () => cart()?.changeNote === undefined)
  expect(cart()?.changeNote).toBeUndefined()

  // With no answer from Claude nothing is saved, and the pane says why.
  world.answer = ''
  await ui.press({ key: 'explain' })
  for (let i = 0; i < 10; i++) await settle()
  expect(cart()?.changeNote).toBeUndefined()
  await ui.unmount()
})

test('leftovers, by the rules: unfinished lines, files nothing imports, the same code twice, a feature that grew a lot', () => {
  expect(stubsIn('a.ts', 'const a = 1\n// TODO: finish the refund path\nthrow new Error("Not implemented")\nconst todoList = []\n')).toEqual([
    { file: 'a.ts', line: 2, text: '// TODO: finish the refund path' },
    { file: 'a.ts', line: 3, text: 'throw new Error("Not implemented")' },
  ])
  // A marker is in capitals and in a comment; "not implemented" is raised, thrown or in a comment.
  expect(
    stubsIn(
      'b.py',
      [
        'todo = load_todos()',
        'const todo = map.blocks.filter(isOpen)',
        "label = 'a stub, a TODO'",
        'const STUB = /\\b(?:TODO|FIXME)\\b/',
        'count = len(items)  # FIXME: counts deleted items too',
        '    raise NotImplementedError',
        '  * XXX: this is a guess',
        'if not implemented(feature): skip()',
        'unimplemented!("refunds")',
      ].join('\n'),
    ).map(s => s.line),
  ).toEqual([5, 6, 7, 9])

  const file = (path: string, imports: string[] = [], routes: string[] = []) => ({ path, lines: 10, symbols: [], routes, imports })
  expect(
    unusedFiles([
      file('src/index.ts', ['src/cart/store.ts']),
      file('src/cart/store.ts', ['src/lib/db.ts']),
      file('src/lib/db.ts'),
      file('src/cart/old.ts'),
      // Started, not imported: a test, a route, a config, a script, a page.
      file('src/cart/store.test.ts', ['src/cart/store.ts']),
      file('src/hooks/pay.ts', [], ['POST /pay']),
      file('vite.config.ts'),
      file('scripts/seed.ts'),
      file('app/cart/page.tsx'),
      // A language whose imports the scan does not follow is not judged.
      file('ios/Cart.swift'),
    ]),
  ).toEqual(['src/cart/old.ts'])

  const body = Array.from({ length: 14 }, (_, i) => `  const total${i} = items.reduce((sum, item) => sum + item.price * ${i}, 0)`).join('\n')
  expect(copiesIn([
    { path: 'src/cart/store.ts', src: `import { db } from '../lib/db'\n${body}\n` },
    { path: 'src/mail/send.ts', src: `import { db } from '../lib/db'\n\n${body}\nexport const send = () => db\n` },
    { path: 'src/lib/db.ts', src: 'export const db = 1\n' },
  ])).toEqual([{ file: 'src/cart/store.ts', other: 'src/mail/send.ts', lines: 14 }])
  // A few lines alike are not a copy.
  expect(copiesIn([{ path: 'a.ts', src: body.split('\n').slice(0, 8).join('\n') }, { path: 'b.ts', src: body.split('\n').slice(0, 8).join('\n') }])).toEqual([])

  expect(growthOf(600, { added: 300, removed: 0 })).toEqual({ net: 300, percent: 100 })
  // Not a large share of what it was; all of it new; a small change.
  expect(growthOf(1000, { added: 160, removed: 0 })).toBeNull()
  expect(growthOf(200, { added: 200, removed: 0 })).toBeNull()
  expect(growthOf(300, { added: 120, removed: 0 })).toBeNull()
})

test('leftovers in the pane: one look tags each feature with what is unused, unfinished or copied, and Claude can clean up', async ($, on) => {
  const body = Array.from({ length: 14 }, (_, i) => `export const total${i} = (items: number[]) => items.reduce((sum, item) => sum + item * ${i}, 0)`).join('\n')
  const map: FeatureMap = {
    project: 'shop',
    blocks: [
      { id: 'cart', name: 'Cart', parent: null, files: ['src/cart/store.ts', 'src/cart/old.ts'] },
      { id: 'mail', name: 'Mail', parent: null, files: ['src/mail/send.ts'] },
      { id: 'core', name: 'Core', parent: null, files: ['src/lib/db.ts', 'src/index.ts'] },
    ],
    edges: [],
  }
  const world = rig(on, map, {
    'src/index.ts': "import './cart/store'\nimport './mail/send'\n",
    'src/lib/db.ts': 'export const db = 1\n',
    'src/cart/store.ts': `import { db } from '../lib/db'\n${body}\nexport const store = db\n`,
    'src/mail/send.ts': `import { db } from '../lib/db'\n${body}\nexport const send = db\n`,
    'src/cart/old.ts': "// TODO: finish the refund path\nexport const refund = () => { throw new Error('not implemented') }\n",
  })
  await $.session.start({ cwd: ROOT, surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const settle = () => $.command.run({ command: 'codeblocks', args: '', origin: { kind: 'composer' } } as never)
  const block = (id: string) => (JSON.parse(world.files.get(`${ROOT}/.codeblocks/map.json`) ?? '{}') as FeatureMap).blocks.find(b => b.id === id)

  // A map that was never looked over is looked over once, at the start.
  await until(settle, () => block('cart')?.size !== undefined)
  expect(block('cart')?.unused).toEqual(['src/cart/old.ts'])
  expect(block('cart')?.unfinished?.map(s => s.line)).toEqual([1, 2])
  expect(block('cart')?.copies).toEqual([{ file: 'src/cart/store.ts', other: 'src/mail/send.ts', lines: 14 }])
  expect(block('mail')?.copies).toEqual([{ file: 'src/mail/send.ts', other: 'src/cart/store.ts', lines: 14 }])
  expect(block('core')?.unused).toBeUndefined()
  // The scan counts a file's last, empty line too.
  expect(block('cart')?.size).toBe(20)
  expect(await ui.find({ type: 'Text', text: '1 unused · 2 unfinished · 1 copied' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Leftovers: 1 unused file · 2 unfinished lines · 1 copy/ })).toBeDefined()

  // The details list them, and one press hands them to Claude with the care to take.
  await ui.press({ key: 'block:cart' })
  expect(await ui.find({ type: 'Text', text: 'Nothing imports these files:' })).toBeDefined()
  await ui.press({ key: 'cleanup' })
  expect(world.prompts[0]).toContain('Clean up the leftovers CodeBlocks found in the feature "Cart" (`cart`)')
  expect(world.prompts[0]).toContain('- src/cart/old.ts')
  expect(world.prompts[0]).toContain('make sure nothing starts or loads it another way')
  expect(world.prompts[0]).toContain('- src/cart/store.ts and src/mail/send.ts (about 14 lines)')

  // Claude removes the unused file and the turn ends: the next look is by itself, and the tag goes.
  world.files.delete(`${ROOT}/src/cart/old.ts`)
  world.listing = world.listing.filter(f => f !== 'src/cart/old.ts')
  const grown = Array.from({ length: 200 }, (_, i) => `export const extra${i} = ${i}`).join('\n')
  await $.tool.call({ tool: 'Edit', file_path: `${ROOT}/src/cart/store.ts`, old_string: 'export const store = db\n', new_string: `export const store = db\n${grown}\n` })
  await settle()
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' } as never)
  await until(settle, () => block('cart')?.unused === undefined && (block('cart')?.size ?? 0) > 200)
  expect(block('cart')?.unused).toBeUndefined()
  expect(block('cart')?.unfinished).toBeUndefined()
  // The same turn added 200 lines to a feature of 17: that is said too.
  expect(block('cart')?.size).toBe(217)
  expect(await ui.find({ type: 'Text', text: /^grew 1176% · 1 copied$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'GREW A LOT' })).toBeDefined()
  await ui.unmount()
})

test('report: one page for the day, from the log alone, saved at the end of every turn and offered the next morning', async ($, on) => {
  // By the rules: requests with what they touched, what changed state, where it stands.
  const at = new Date(2026, 11, 23, 14, 5).toISOString()
  const page = buildReport(
    {
      ...SHOP,
      blocks: SHOP.blocks.map(b =>
        b.id === 'mail'
          ? { ...b, status: 'broken' as const, statusNote: 'no recipient' }
          : b.id === 'cart'
            ? { ...b, status: 'untested' as const, changed: ['src/cart/store.ts'], lines: { 'src/cart/store.ts': { added: 4, removed: 1 } }, unused: ['src/cart/old.ts'] }
            : b,
      ),
    },
    {
      cart: [
        { at, kind: 'edit', by: 'claude', file: 'src/cart/store.ts', text: 'Edited src/cart/store.ts', task: 'add a coupon', count: 2 },
        { at: new Date(2026, 11, 22, 9, 0).toISOString(), kind: 'edit', by: 'claude', file: 'src/cart/old.ts', text: 'Edited', task: 'yesterday' },
      ],
      mail: [{ at, kind: 'status', by: 'claude', text: 'Marked broken: no recipient' }],
    },
    '2026-12-23',
  )
  expect(page.split('\n')).toEqual([
    '# shop: 23 Dec',
    '',
    '## What was done',
    '- **add a coupon**',
    '  - Cart: src/cart/store.ts ×2',
    '',
    '## What changed state',
    '- 14:05 · Mail · Marked broken: no recipient',
    '',
    '## Where it stands',
    '- **New and changed (1):** Cart (+4 −1 lines)',
    '- **Broken (1):** Mail (no recipient)',
    '- **Working (1):** Core',
    '- **Leftovers:** 1 unused file',
    '',
  ])
  // A day with nothing logged has no report.
  expect(buildReport(SHOP, {}, '2026-12-23')).toBe('')
  expect(dayLabel('2026-01-05')).toBe('5 Jan')

  const world = rig(on, SHOP)
  const today = dayOf(Date.now())
  // Yesterday's report was written and never opened.
  world.store.set(`report-day:${ROOT}`, '2020-01-01')
  world.files.set(`${ROOT}/.codeblocks/reports/2020-01-01.md`, '# shop: 1 Jan\n\n## What was done\n- **the old work**\n')
  await $.session.start({ cwd: ROOT, surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const settle = () => $.command.run({ command: 'codeblocks', args: '', origin: { kind: 'composer' } } as never)
  await settle()
  expect(await ui.find({ type: 'Text', text: /^The report from 1 Jan is ready/ })).toBeDefined()
  await ui.press({ key: 'open-waiting-report' })
  expect(await ui.find({ type: 'Text', text: 'Report · 1 Jan' })).toBeDefined()
  expect(world.store.get(`report-seen:${ROOT}`)).toBe('2020-01-01')
  await ui.press({ key: 'close-report' })
  expect(await ui.find({ key: 'block:cart' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^The report from 1 Jan is ready/ })).toBeUndefined()

  // A turn does some work. At its end today's report is on disk.
  await $.prompt.submit({ text: 'add a coupon to the cart', wait: true, origin: { kind: 'composer' } })
  await $.tool.call({ tool: 'Edit', file_path: `${ROOT}/src/cart/store.ts`, old_string: 'a = 1', new_string: 'a = 2' })
  await settle()
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' } as never)
  const file = `${ROOT}/.codeblocks/reports/${today}.md`
  await until(settle, () => world.files.has(file))
  const saved = world.files.get(file) ?? ''
  expect(saved).toContain('- **add a coupon to the cart**')
  expect(saved).toContain('  - Cart: src/cart/store.ts')
  expect(saved).toContain('Marked needs testing: changed since it was tested (src/cart/store.ts)')
  expect(saved).toContain('- **New and changed (1):** Cart (+1 −1 lines)')
  expect(world.store.get(`report-day:${ROOT}`)).toBe(today)

  // The Report button shows today's, and it can be copied.
  await ui.press({ key: 'report' })
  expect(await ui.find({ type: 'Text', text: `Report · ${dayLabel(today)}` })).toBeDefined()
  expect(await ui.find({ key: 'copy-report' })).toBeDefined()
  await ui.press({ key: 'close-report' })
  await ui.unmount()
})
