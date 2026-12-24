import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import type { FeatureMap } from '../types'
import { allFlagsPass, buildReport, dayLabel, dayOf, dependentsOf, fixBrief, flagsTally, flagWord, indexMap, parseNumstat, readFlagRun, snowSvg, testBrief } from '../hooks/graph'
import { copiesIn, growthOf, stubsIn, unusedFiles } from '../hooks/leftovers'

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

const ROOT = '/work/shop'

// A shop: the cart and the mail both rely on the core.
const SHOP: FeatureMap = {
  project: 'shop',
  blocks: [
    { id: 'cart', name: 'Cart', parent: null, files: ['src/cart/store.ts'], status: 'working', flags: [PASSED] },
    { id: 'mail', name: 'Mail', parent: null, files: ['src/mail/send.ts'] },
    { id: 'core', name: 'Core', parent: null, files: ['src/lib/db.ts'], status: 'working', flags: [PASSED] },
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
    // Every part of a feature's details is open, as for someone who pressed "Show all".
    store: new Map<string, unknown>([['sections', '["all"]']]),
    prompts: [] as string[],
    clock: undefined as unknown as ReturnType<typeof mock.clock>,
    answer: '' as string,
    asked: [] as { system?: string; prompt: string }[],
  }
  world.clock = mock.clock(on)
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
  on('fs.remove', (_, e) => { files.delete((e as unknown as { path: string }).path); return { value: undefined as never } })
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
    updates: [{ block: 'cart', status: 'untested', note: 'looked at it again' }],
  })
  expect(saved().blocks.find(b => b.id === 'cart')?.ripple).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: 'may be affected by Core' })).toBeUndefined()
  await ui.unmount()
})

const CART_FLAGS = [
  { name: 'Adding an item', checks: 'Adding an item raises the total.', expects: 'The total grows by the price of the item.', file: 'tests/cart.test.ts', test: 'adds an item' },
  { name: 'Empty cart', checks: 'A cart with nothing in it has a total.', expects: 'The total is zero.', file: 'tests/cart.test.ts', test: 'empty cart totals zero' },
]
const CART_PASS = ' ✓ adds an item (2 ms)\n ✓ empty cart totals zero (1 ms)\n\nTests: 2 passed, 2 total\n'
const CART_FAIL = [
  ' ✓ adds an item (2 ms)',
  ' ✕ empty cart totals zero (3 ms)',
  '',
  '  ● empty cart totals zero',
  '',
  '    expect(received).toBe(expected)',
  '',
  '    Expected: 0',
  '    Received: 5',
  '',
  'Tests: 1 failed, 1 passed, 2 total',
].join('\n')

test('flags, by the rules: what each reported is read from the run, and only flags that name a test count', () => {
  // A runner that lists each test: the failed one is found by name, with what happened instead.
  expect(readFlagRun(CART_FAIL, 1, CART_FLAGS)).toEqual([
    { state: 'passed' },
    { state: 'failed', got: 'Expected: 0 · Received: 5' },
  ])
  expect(readFlagRun(CART_PASS, 0, CART_FLAGS)).toEqual([{ state: 'passed' }, { state: 'passed' }])
  // A summary line that names the test and the reason.
  expect(readFlagRun('FAILED tests/test_cart.py::test_empty - AssertionError: assert 5 == 0\n1 failed, 1 passed', 1, [
    { name: 'Empty', checks: '', expects: '', file: 'tests/test_cart.py', test: 'test_empty' },
  ])).toEqual([{ state: 'failed', got: 'AssertionError: assert 5 == 0' }])
  // A quiet run that exited clean passed them all; a quiet run that failed says nothing of any.
  expect(readFlagRun('ok\n', 0, CART_FLAGS)).toEqual([{ state: 'passed' }, { state: 'passed' }])
  expect(readFlagRun('Segmentation fault', 139, CART_FLAGS)).toEqual([{}, {}])
  // A run that named some flags says nothing of one it did not name: it was not run.
  expect(readFlagRun(' ✓ adds an item (2 ms)\n', 0, CART_FLAGS)).toEqual([{ state: 'passed' }, {}])
  // A flag in words only is never passed.
  expect(readFlagRun('ok\n', 0, [{ name: 'Words', checks: 'x', expects: 'y' }])).toEqual([{}])

  const flags = [
    { ...CART_FLAGS[0], state: 'passed' as const },
    { ...CART_FLAGS[1], state: 'passed' as const, stale: true },
    { name: 'Words', checks: 'x', expects: 'y', state: 'passed' as const },
  ] as Parameters<typeof flagsTally>[0]
  expect(flagsTally(flags)).toEqual({ total: 2, passed: 1, failed: 0, unproven: 1 })
  expect(flags.map(flagWord)).toEqual(['passed', 'not run', 'not proven'])
  expect(allFlagsPass(flags)).toBe(false)
  expect(allFlagsPass([flags[0] as (typeof flags)[number]])).toBe(true)
  // No flags is not "all passed".
  expect(allFlagsPass([])).toBe(false)

  // The wave's snow: one drawing that animates itself, the same every time, well inside the size a drawing may have.
  const snow = snowSvg()
  expect(snow).toBe(snowSvg())
  expect(snow.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true)
  expect(snow.match(/<g class="f"/g)).toHaveLength(170)
  expect(snow).toContain('@keyframes fall')
  expect(snow.length).toBeLessThan(131072)
  // Nothing a drawing may not hold: no script, no link, no image, no backslash.
  expect(/<script|href|url\(|<image|\\/.test(snow)).toBe(false)

  // The brief for a fix carries only what failed: what it expects, and what it got.
  const brief = fixBrief(
    [{ block: SHOP.blocks[0] as FeatureMap['blocks'][number], flags: [{ ...CART_FLAGS[1], state: 'failed', got: 'Expected: 0 · Received: 5' }] as never, command: 'npm test -- cart' }],
    { n: 2, of: 3 },
  )
  expect(brief).toMatch(/^Fix the flags CodeBlocks found failing in the feature "Cart" \(`cart`\)\./)
  expect(brief).toContain('This is try 2 of 3')
  expect(brief).toContain('Expects: The total is zero.')
  expect(brief).toContain('Got: Expected: 0 · Received: 5')
  expect(brief).not.toContain('Adding an item')
  // The brief for placing flags names the moving parts the map already knows.
  expect(testBrief(SHOP, indexMap(SHOP), 'core', '')).toContain('way in: Cart uses it')
  expect(testBrief(SHOP, indexMap(SHOP), 'cart', '')).toContain('way out: it uses Core')
})

test('no flags, no green: Claude cannot call a feature working; flags placed with their command are run at once and colour it', async ($, on) => {
  const world = rig(on, { ...SHOP, blocks: SHOP.blocks.map(b => (b.id === 'cart' ? { id: b.id, name: b.name, parent: null, files: b.files } : b)) })
  world.shell = command => (command.includes('cart') ? { exitCode: 0, stdout: CART_PASS } : { exitCode: 0, stdout: ' ✓ it works\n' })
  // The flags are files of the project.
  world.listing.push('tests/cart.test.ts', 'tests/db.test.ts')
  await $.session.start({ cwd: ROOT, surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const block = (id: string) => (JSON.parse(world.files.get(`${ROOT}/.codeblocks/map.json`) ?? '{}') as FeatureMap).blocks.find(b => b.id === id)
  const tell = (id: string, update: Record<string, unknown>) =>
    $.tool.run({ tool: 'mcp__codeblocks-pane__update_blocks', tool_use_id: 'toolu_x', updates: [{ block: id, ...update }] } as never)
  const endTurn = () => $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' } as never)
  const settle = () => $.command.run({ command: 'codeblocks', args: '', origin: { kind: 'composer' } } as never)

  // Its word is not enough: the feature stays yellow, and the button says why.
  const early = await tell('cart', { status: 'working', note: 'looks right' })
  expect(String(early.result)).toContain('Cart: not marked working')
  expect(block('cart')?.status).toBe('untested')
  expect(await ui.find({ type: 'Text', text: /· no flags/ })).toBeDefined()
  expect(world.ran).toEqual([])

  // Flags, each a unit test, and the command that runs them: the plugin runs it there and then.
  const placed = await tell('cart', { note: 'placed on the total', flags: CART_FLAGS, command: 'npm test -- cart' })
  expect(world.ran).toEqual(['npm test -- cart'])
  expect(String(placed.result)).toContain('Cart: 2 flags placed.')
  expect(String(placed.result)).toContain('Cart: 2 of 2 flags passed. It is working.')
  expect(block('cart')?.status).toBe('working')
  expect(block('cart')?.statusNote).toBe('all 2 flags passed')
  expect(block('cart')?.flags?.map(f => f.state)).toEqual(['passed', 'passed'])
  // The command may run by itself from now on.
  expect(JSON.parse(String(world.store.get('trusted')))).toEqual([`${ROOT}\nnpm test -- cart`])
  expect(await ui.find({ type: 'Text', text: /2\/2 flags/ })).toBeDefined()

  // The flags sit under Checkflags in the details; pressing one opens what it checks and what it expects.
  await ui.press({ key: 'block:cart' })
  expect(await ui.find({ type: 'Text', text: '2 of 2 passed' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /The total is zero/ })).toBeUndefined()
  await ui.press({ key: 'flag:1' })
  expect(await ui.find({ type: 'Text', text: /A cart with nothing in it has a total/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /The total is zero/ })).toBeDefined()
  // Each thing has its own line and label: what it checks, what it expects, and the test that carries it.
  expect(await ui.find({ type: 'Text', text: 'A cart with nothing in it has a total.' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'The total is zero.' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'tests/cart.test.ts' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'empty cart totals zero' })).toBeDefined()
  await ui.press({ key: 'flag:1' })
  expect(await ui.find({ type: 'Text', text: /The total is zero/ })).toBeUndefined()
  // Working is not a button.
  expect(await ui.find({ key: 'status:working' })).toBeUndefined()

  // Core gets its flags too.
  await tell('core', { flags: [{ name: 'Connects', checks: 'It opens the database.', expects: 'A connection.', file: 'tests/db.test.ts', test: 'it works' }], command: 'npm test -- db' })
  expect(block('core')?.status).toBe('working')

  // A turn edits Core. At its end Core's flags run by themselves, and only Core's:
  // Cart relies on Core, so it is tagged, and its flags wait for a wave or a press.
  world.ran.length = 0
  await $.tool.call({ tool: 'Edit', file_path: `${ROOT}/src/lib/db.ts`, old_string: 'a = 1', new_string: 'a = 2' })
  await until(settle, () => block('core')?.flags?.every(f => f.stale === true) === true)
  expect(block('core')?.status).toBe('untested')
  expect(block('core')?.flags?.every(f => f.stale === true)).toBe(true)
  await endTurn()
  await until(settle, () => block('core')?.status === 'working')
  expect(world.ran).toEqual(['npm test -- db'])
  expect(block('core')?.status).toBe('working')
  expect(block('cart')?.ripple).toEqual(['core'])
  expect(block('cart')?.status).toBe('working')

  // The next turn breaks Cart: one flag fails, and says what it got where it expected something else.
  world.ran.length = 0
  world.shell = command => (command.includes('cart') ? { exitCode: 1, stdout: CART_FAIL } : { exitCode: 0, stdout: ' ✓ it works\n' })
  await $.tool.call({ tool: 'Edit', file_path: `${ROOT}/src/cart/store.ts`, old_string: 'a = 1', new_string: 'a = 5' })
  await settle()
  await endTurn()
  await until(settle, () => block('cart')?.status === 'broken')
  expect(world.ran).toEqual(['npm test -- cart'])
  expect(block('cart')?.status).toBe('broken')
  expect(block('cart')?.statusNote).toBe('1 of 2 flags failed: Empty cart')
  expect(block('cart')?.flags?.map(f => f.state)).toEqual(['passed', 'failed'])
  expect(block('cart')?.flags?.[1]?.got).toBe('Expected: 0 · Received: 5')
  // A failed flag is open without a press, with what it got.
  expect(await ui.find({ type: 'Text', text: '1 failed · 1 of 2 passed' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Expected: 0 · Received: 5/ })).toBeDefined()
  expect(await ui.find({ key: 'fix:cart' })).toBeDefined()

  // A turn that edits nothing runs nothing.
  world.ran.length = 0
  await endTurn()
  for (let i = 0; i < 10; i++) await settle()
  expect(world.ran).toEqual([])

  // A command that arrived with the map, and was never allowed here, does not run by itself.
  world.store.set('trusted', '[]')
  await $.session.start({ cwd: ROOT, surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'Edit', file_path: `${ROOT}/src/lib/db.ts`, old_string: 'a = 2', new_string: 'a = 3' })
  await settle()
  await endTurn()
  for (let i = 0; i < 10; i++) await settle()
  expect(world.ran).toEqual([])
  // "Run its flags" runs it once; "Let them run by itself" allows it from then on.
  await ui.press({ key: 'block:core' })
  expect(await ui.find({ type: 'Text', text: /it runs by itself only once you allow it on this computer/ })).toBeDefined()
  await ui.press({ key: 'quick' })
  await until(settle, () => block('core')?.status === 'working')
  expect(world.ran).toEqual(['npm test -- db'])
  await ui.press({ key: 'trust' })
  expect(JSON.parse(String(world.store.get('trusted')))).toEqual([`${ROOT}\nnpm test -- db`])
  await ui.unmount()
})

// A shop where Cart and Core carry flags and their commands, and Mail has none.
const FLAGGED: FeatureMap = {
  ...SHOP,
  blocks: [
    { id: 'cart', name: 'Cart', parent: null, files: ['src/cart/store.ts'], status: 'broken', statusNote: '1 of 2 flags failed: Empty cart', flags: [{ ...CART_FLAGS[0], state: 'passed' }, { ...CART_FLAGS[1], state: 'failed', got: 'Expected: 0 · Received: 5' }] as never, proof: { command: 'npm test -- cart', at: '2026-01-01T00:00:00.000Z' } },
    { id: 'mail', name: 'Mail', parent: null, files: ['src/mail/send.ts'] },
    { id: 'core', name: 'Core', parent: null, files: ['src/lib/db.ts'], flags: [{ name: 'Connects', checks: 'It opens the database.', expects: 'A connection.', file: 'tests/db.test.ts', test: 'it works' }], proof: { command: 'npm test -- db', at: '2026-01-01T00:00:00.000Z' } },
  ],
}

test('the fix loop: Claude is kept on a broken feature, its flags run after each try, and it is asked again until they pass or three tries are used', async ($, on) => {
  const world = rig(on, FLAGGED)
  world.shell = command => (command.includes('cart') ? { exitCode: 1, stdout: CART_FAIL } : { exitCode: 0, stdout: ' ✓ it works\n' })
  await $.session.start({ cwd: ROOT, surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const block = (id: string) => (JSON.parse(world.files.get(`${ROOT}/.codeblocks/map.json`) ?? '{}') as FeatureMap).blocks.find(b => b.id === id)
  const focus = () => (JSON.parse(world.files.get(`${ROOT}/.codeblocks/focus.json`) ?? '{}') as { blockId?: string | null }).blockId ?? null
  const endTurn = (isAborted = false) => $.turn.complete({ answer: '', durationMs: 1, isAborted, turnId: 't', reason: 'answer' } as never)
  const settle = () => $.command.run({ command: 'codeblocks', args: '', origin: { kind: 'composer' } } as never)

  // One press: Claude is focused on the feature and handed only what failed.
  await ui.press({ key: 'fix:cart' })
  expect(world.prompts).toHaveLength(1)
  expect(world.prompts[0]).toMatch(/^Fix the flags CodeBlocks found failing in the feature "Cart"/)
  expect(world.prompts[0]).toContain('Got: Expected: 0 · Received: 5')
  expect(world.prompts[0]).toContain('Run them with: `npm test -- cart`')
  expect(focus()).toBe('cart')
  expect(await ui.find({ type: 'Text', text: /try 1 of 3 · until its flags pass/ })).toBeDefined()

  // Its turn ends and the flags still fail: it is asked again, by itself.
  await endTurn()
  await until(settle, () => world.prompts.length === 2)
  expect(world.prompts[1]).toContain('This is try 2 of 3')
  expect(world.ran.filter(c => c.includes('cart'))).toHaveLength(1)
  await endTurn()
  await until(settle, () => world.prompts.length === 3)
  expect(world.prompts[2]).toContain('This is try 3 of 3')
  // The third try fails too: the loop stops, says so in the log, and lets go of Claude.
  await endTurn()
  await until(settle, () => focus() === null)
  for (let i = 0; i < 6; i++) await settle()
  expect(world.prompts).toHaveLength(3)
  expect(focus()).toBe(null)
  expect(block('cart')?.status).toBe('broken')
  await ui.press({ key: 'block:cart' })
  expect(await ui.find({ type: 'Text', text: /still failing after 3 tries/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /until its flags pass/ })).toBeUndefined()

  // Pressed again, and this time the fix holds: the flags pass, the feature is green, the loop is over.
  await ui.press({ key: 'fix:cart' })
  expect(world.prompts).toHaveLength(4)
  world.shell = () => ({ exitCode: 0, stdout: CART_PASS })
  await endTurn()
  await until(settle, () => block('cart')?.status === 'working')
  expect(block('cart')?.status).toBe('working')
  await until(settle, () => focus() === null)
  for (let i = 0; i < 6; i++) await settle()
  expect(await ui.find({ type: 'Text', text: /Cart: every flag passes/ })).toBeDefined()
  expect(world.prompts).toHaveLength(4)

  // A message of your own while a fix is running takes the loop over: nothing more is asked by itself.
  world.shell = command => (command.includes('cart') ? { exitCode: 1, stdout: CART_FAIL } : { exitCode: 0 })
  await ui.press({ key: 'quick' })
  await until(settle, () => block('cart')?.status === 'broken')
  await ui.press({ key: 'fix:cart' })
  expect(world.prompts).toHaveLength(5)
  await $.prompt.submit({ text: 'wait, look at the coupon code first', wait: true, origin: { kind: 'composer' } } as never)
  await endTurn()
  for (let i = 0; i < 10; i++) await settle()
  expect(world.prompts.filter(p => p.startsWith('Fix the flags'))).toHaveLength(3 + 1 + 1)
  expect(focus()).toBe(null)
  await ui.unmount()
})

test('the wave: one press runs every feature\'s flags again in the order of the pane, with no agent; Test does the same for one feature', async ($, on) => {
  const world = rig(on, FLAGGED)
  world.shell = command => (command.includes('cart') ? { exitCode: 0, stdout: CART_PASS } : { exitCode: 0, stdout: ' ✓ it works\n' })
  await $.session.start({ cwd: ROOT, surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const block = (id: string) => (JSON.parse(world.files.get(`${ROOT}/.codeblocks/map.json`) ?? '{}') as FeatureMap).blocks.find(b => b.id === id)
  const settle = () => $.command.run({ command: 'codeblocks', args: '', origin: { kind: 'composer' } } as never)

  // Core has flags that never ran: Test runs them, and sends no agent.
  await ui.press({ key: 'test:core' })
  await until(settle, () => block('core')?.status === 'working')
  expect(world.ran).toEqual(['npm test -- db'])
  expect(block('core')?.status).toBe('working')
  expect(block('core')?.statusNote).toBe('all 1 flag passed')

  // The wave goes down the pane: Cart (broken) is first, then Mail, then Core (working).
  // Snow falls behind the pane while it runs.
  world.ran.length = 0
  await ui.press({ key: 'wave' })
  await until(settle, () => block('cart')?.status === 'working')
  expect(await ui.find({ type: 'Svg' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Wave · 1 of 3 · Cart$/ })).toBeDefined()
  // Cart's flags passed: it is green already, and still sits where it was while the wave travels.
  expect(world.ran).toEqual(['npm test -- cart'])
  expect(await ui.find({ type: 'Text', text: /Broken · 1 feature/ })).toBeDefined()
  // The wave moves on in its own time: over Mail, which has no flags, and on to Core.
  for (let i = 0; i < 80 && (await ui.find({ key: 'wave-stop' })) !== undefined; i++) {
    await world.clock.advance(120)
    await settle()
  }
  expect(world.ran).toEqual(['npm test -- cart', 'npm test -- db'])
  expect(block('cart')?.flags?.map(f => f.state)).toEqual(['passed', 'passed'])
  expect(block('cart')?.flags?.[1]?.got).toBeUndefined()
  expect(block('mail')?.status).toBeUndefined()
  // It is over: the snow is gone, the button is back, and the features take their new places.
  expect(await ui.find({ key: 'wave-stop' })).toBeUndefined()
  expect(await ui.find({ key: 'wave' })).toBeDefined()
  expect(await ui.find({ type: 'Svg' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /Broken · 0 features/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Working · 2 features/ })).toBeDefined()
  await ui.unmount()
})

test('a map from an earlier version: a green feature with no flags needs a test again, and its checklist becomes flags in words only', async ($, on) => {
  const old = {
    ...SHOP,
    blocks: [
      { id: 'cart', name: 'Cart', parent: null, files: ['src/cart/store.ts'], status: 'working', checks: [{ text: 'Adding an item raises the total', state: 'passed' }] },
      { id: 'core', name: 'Core', parent: null, files: ['src/lib/db.ts'], status: 'working', flags: [PASSED] },
    ],
    edges: [],
  } as unknown as FeatureMap
  rig(on, old)
  await $.session.start({ cwd: ROOT, surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /Working · 1 feature/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Needs testing · 1 feature/ })).toBeDefined()
  await ui.press({ key: 'block:cart' })
  expect(await ui.find({ type: 'Text', text: /no flags yet: a test places them/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /· not proven/ })).toBeDefined()
  await ui.press({ key: 'flag:0' })
  expect(await ui.find({ type: 'Text', text: /Words only: no test carries it yet/ })).toBeDefined()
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
  expect(await ui.find({ type: 'Text', text: /more lines than when you last looked/ })).toBeDefined()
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

test('a feature\'s details are an index: one line for each kind of thing with its headline, opened one at a time or all at once, and remembered', async ($, on) => {
  const world = rig(on, FLAGGED)
  // Nothing is open, as on a first visit.
  world.store.delete('sections')
  await $.session.start({ cwd: ROOT, surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'block:core' })
  // Each line says what it is and its headline; what is behind it is not drawn.
  expect(await ui.find({ type: 'Text', text: '▸ CHECKFLAGS' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '0 of 1 passed' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'relies on 0 · affects 2' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '1 file' })).toBeDefined()
  expect(await ui.find({ key: 'flag:0' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: 'src/lib/db.ts' })).toBeUndefined()
  // One press opens one line, and it is kept across sessions.
  await ui.press({ key: 'sec:files' })
  expect(await ui.find({ type: 'Text', text: '▾ FILES' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'src/lib/db.ts' })).toBeDefined()
  expect(await ui.find({ key: 'flag:0' })).toBeUndefined()
  expect(world.store.get('sections')).toBe('["files"]')
  // It stays open on the next feature looked at.
  await ui.press({ key: 'block:mail' })
  expect(await ui.find({ type: 'Text', text: 'src/mail/send.ts' })).toBeDefined()
  // Cart has a failed flag: its flags are open without a press, with what the flag got.
  await ui.press({ key: 'block:cart' })
  expect(await ui.find({ type: 'Text', text: '1 failed · 1 of 2 passed' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Expected: 0 · Received: 5/ })).toBeDefined()
  // "Show all" opens every line; "Collapse all" closes them.
  await ui.press({ key: 'sec-all' })
  expect(await ui.find({ key: 'status:untested' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Nothing recorded yet|Focused Claude|Marked/ })).toBeDefined()
  await ui.press({ key: 'sec-all' })
  expect(await ui.find({ key: 'status:untested' })).toBeUndefined()
  expect(world.store.get('sections')).toBe('[]')
  await ui.unmount()
})
