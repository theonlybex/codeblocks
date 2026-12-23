// The static pass: list the project's source files once, read each, and pull
// out exports, routes and resolved local imports. Text in, plain data out.
import type { EngineInterface } from 'claude-code'

export type Scanned = {
  path: string
  lines: number
  symbols: string[]
  routes: string[]
  imports: string[]
}
export type Scan = { files: Scanned[]; isCut: boolean }
export type Alias = { prefix: string; targets: string[] }

const CODE_EXT = new Set([
  '.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.vue', '.svelte', '.astro',
  '.py', '.go', '.rb', '.php', '.java', '.kt', '.swift', '.rs', '.cs', '.dart',
  '.css', '.scss', '.sql', '.prisma', '.graphql',
])
const JS_EXT = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.svelte', '.astro']
const SKIP_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', 'out', '.next', '.nuxt',
  '.svelte-kit', '.output', 'coverage', '.codeblocks', 'vendor', '__pycache__',
  '.venv', 'venv', 'target', '.turbo', '.cache', 'Pods', 'DerivedData',
  '.idea', '.vscode', '.expo',
])
const MAX_FILES = 1500
const MAX_CHARS = 400_000
const BATCH = 12

export const extname = (p: string) => {
  const base = p.slice(p.lastIndexOf('/') + 1)
  const dot = base.lastIndexOf('.')

  return dot > 0 ? base.slice(dot) : ''
}
export const dirname = (p: string) =>
  p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '.'

export function normalize(p: string): string {
  const out: string[] = []
  for (const part of p.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..' && out.length > 0 && out[out.length - 1] !== '..') out.pop()
    else out.push(part)
  }

  return out.join('/')
}

export const isSource = (path: string) =>
  CODE_EXT.has(extname(path)) &&
  !/\.min\.(js|css)$/.test(path) &&
  !path.endsWith('.d.ts') &&
  !path.split('/').some(part => SKIP_DIRS.has(part))

async function listFiles($: EngineInterface, root: string): Promise<string[]> {
  try {
    const git = await $.process.run(
      ['git', 'ls-files', '-co', '--exclude-standard'],
      { cwd: root, timeoutMs: 20_000 },
    )
    if (git.exitCode === 0 && git.stdout.trim() !== '') {
      return git.stdout.split('\n').filter(Boolean)
    }
  } catch {
    // Not a git checkout, or no git: walk the folder instead.
  }
  const out: string[] = []
  const walk = async (dir: string): Promise<void> => {
    if (out.length > MAX_FILES * 4) return
    const entries = await $.fs.list(dir === '' ? root : `${root}/${dir}`)
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const path = dir === '' ? entry.name : `${dir}/${entry.name}`
      if (entry.kind === 'dir') {
        if (!SKIP_DIRS.has(entry.name)) await walk(path)
      } else if (entry.kind === 'file') out.push(path)
    }
  }
  await walk('')

  return out
}

// tsconfig/jsconfig "paths" such as "@/*": ["./src/*"].
export function readAliases(configs: string[]): Alias[] {
  const aliases: Alias[] = []
  for (const raw of configs) {
    try {
      const bare = raw.replace(
        /("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
        (_all, str: string | undefined) => str ?? '',
      )
      const json = JSON.parse(bare.replace(/,(\s*[}\]])/g, '$1')) as {
        compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> }
      }
      const base = json.compilerOptions?.baseUrl ?? '.'
      for (const [key, targets] of Object.entries(json.compilerOptions?.paths ?? {})) {
        aliases.push({
          prefix: key.replace(/\*$/, ''),
          targets: targets.map(t => {
            const joined = normalize(`${base}/${t.replace(/\*$/, '')}`)

            return joined === '' ? '' : `${joined}/`
          }),
        })
      }
    } catch {
      // A config that does not parse adds no aliases.
    }
  }
  for (const prefix of ['@/', '~/']) {
    if (!aliases.some(a => a.prefix === prefix)) {
      aliases.push({ prefix, targets: ['src/', ''] })
    }
  }

  return aliases
}

export function analyze(
  path: string,
  src: string,
  has: (path: string) => boolean,
  aliases: Alias[],
): Scanned {
  const ext = extname(path)
  const imports = new Set<string>()
  const symbols: string[] = []
  const routes: string[] = []

  const tryResolve = (base: string): string | null => {
    const clean = normalize(base)
    if (has(clean)) return clean
    const bare = clean.replace(/\.(js|mjs|cjs|jsx)$/, '')
    for (const e of JS_EXT) if (has(bare + e)) return bare + e
    for (const e of JS_EXT) if (has(`${clean}/index${e}`)) return `${clean}/index${e}`

    return null
  }
  const resolveJs = (spec: string): string | null => {
    if (spec.startsWith('.')) return tryResolve(`${dirname(path)}/${spec}`)
    for (const a of aliases) {
      if (!spec.startsWith(a.prefix)) continue
      for (const t of a.targets) {
        const hit = tryResolve(t + spec.slice(a.prefix.length))
        if (hit) return hit
      }
    }

    return tryResolve(spec) ?? tryResolve(`src/${spec}`)
  }
  const resolvePy = (mod: string): string | null => {
    let base: string
    if (mod.startsWith('.')) {
      const dots = (/^\.+/.exec(mod) as RegExpExecArray)[0].length
      let dir = dirname(path)
      for (let i = 1; i < dots; i++) dir = dirname(dir)
      base = `${dir}/${mod.slice(dots).replace(/\./g, '/')}`
    } else base = mod.replace(/\./g, '/')
    for (const prefix of ['', 'src/', 'app/']) {
      for (const cand of [`${prefix}${base}.py`, `${prefix}${base}/__init__.py`]) {
        const clean = normalize(cand)
        if (has(clean)) return clean
      }
    }

    return null
  }
  const add = (hit: string | null) => {
    if (hit && hit !== path) imports.add(hit)
  }

  if (JS_EXT.includes(ext) || ext === '.css' || ext === '.scss') {
    const spec =
      /(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]|import\s*['"]([^'"]+)['"]|require\(\s*['"]([^'"]+)['"]\s*\)|import\(\s*['"]([^'"]+)['"]\s*\)|@import\s+['"]([^'"]+)['"]/g
    for (const m of src.matchAll(spec)) {
      const found = m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5]
      if (found) add(resolveJs(found))
    }
    for (const m of src.matchAll(
      /export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|class|const|let|var|interface|type|enum)\s+([A-Za-z_$][\w$]*)/g,
    )) {
      if (m[1]) symbols.push(m[1])
    }
    for (const m of src.matchAll(
      /\b(?:app|router|server|api)\.(get|post|put|patch|delete)\(\s*['"`]([^'"`]+)/g,
    )) {
      routes.push(`${(m[1] as string).toUpperCase()} ${m[2]}`)
    }
    for (const m of src.matchAll(
      /export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE)\b/g,
    )) {
      const at = path.replace(/^(src\/)?app\//, '').replace(/\/route\.\w+$/, '')
      routes.push(`${m[1]} /${at}`)
    }
    const page = /^(?:src\/)?(app|pages)\/(.*?)\/?(page|index)?\.(tsx|jsx|ts|js)$/.exec(path)
    if (page && (page[3] || page[1] === 'pages') && !path.includes('/api/')) {
      routes.push(`page /${(page[2] ?? '').replace(/\/?index$/, '')}`)
    }
  } else if (ext === '.py') {
    for (const m of src.matchAll(/^\s*from\s+(\.*[\w.]*)\s+import\s+([\w*,\s()]+)/gm)) {
      const mod = m[1] as string
      const whole = resolvePy(mod)
      if (whole) add(whole)
      else if (mod.startsWith('.')) {
        const names = (m[2] as string).replace(/[()]/g, '').split(',')
        for (const name of names) {
          const first = name.trim().split(/\s+/)[0]
          if (first) add(resolvePy(`${mod}${mod.endsWith('.') ? '' : '.'}${first}`))
        }
      }
    }
    for (const m of src.matchAll(/^\s*import\s+([\w.]+)/gm)) add(resolvePy(m[1] as string))
    for (const m of src.matchAll(/^(?:async\s+)?(?:def|class)\s+([A-Za-z_]\w*)/gm)) {
      const name = m[1] as string
      if (!name.startsWith('_')) symbols.push(name)
    }
    for (const m of src.matchAll(/@\w+\.(get|post|put|patch|delete|route)\(\s*['"]([^'"]+)/g)) {
      routes.push(`${(m[1] as string).toUpperCase()} ${m[2]}`)
    }
  }

  return {
    path,
    lines: src === '' ? 0 : src.split('\n').length,
    symbols: [...new Set(symbols)].slice(0, 20),
    routes: [...new Set(routes)],
    imports: [...imports].sort(),
  }
}

// Every source file of the project, as the map would list it.
export async function listSourceFiles($: EngineInterface, root: string): Promise<string[]> {
  return (await listFiles($, root)).filter(isSource).sort()
}

export async function scanProject(
  $: EngineInterface,
  root: string,
  onProgress: (done: number, total: number) => Promise<unknown>,
  // Filled with the text of each file read, for a caller that needs more than the scan.
  sources?: Map<string, string>,
): Promise<Scan> {
  const all = (await listFiles($, root)).filter(isSource).sort()
  const paths = all.slice(0, MAX_FILES)
  const known = new Set(paths)
  const has = (p: string) => known.has(p)

  const configs: string[] = []
  for (const name of ['tsconfig.json', 'jsconfig.json']) {
    try {
      configs.push(await $.fs.read(`${root}/${name}`))
    } catch {
      // No such config.
    }
  }
  const aliases = readAliases(configs)

  const files: Scanned[] = []
  for (let i = 0; i < paths.length; i += BATCH) {
    const batch = paths.slice(i, i + BATCH)
    const read = await Promise.all(
      batch.map(async path => {
        try {
          const src = await $.fs.read(`${root}/${path}`)
          if (src.length <= MAX_CHARS) sources?.set(path, src)

          return analyze(path, src.length > MAX_CHARS ? '' : src, has, aliases)
        } catch {
          // Unreadable or too large: still a file of the project.
          return analyze(path, '', has, aliases)
        }
      }),
    )
    files.push(...read)
    await onProgress(files.length, paths.length)
  }

  return { files, isCut: all.length > paths.length }
}

// The scan as compact text for the model: one line per file, by directory.
export function digest(scan: Scan, budget = 70_000): string {
  const dirs = new Map<string, Scanned[]>()
  for (const f of scan.files) {
    const d = dirname(f.path)
    dirs.set(d, [...(dirs.get(d) ?? []), f])
  }
  const importedBy = new Map<string, number>()
  for (const f of scan.files) {
    for (const i of f.imports) importedBy.set(i, (importedBy.get(i) ?? 0) + 1)
  }
  const hubs = [...importedBy.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12)

  const build = (symbolsPerFile: number) => {
    const out: string[] = [
      `${scan.files.length} source files in ${dirs.size} directories.`,
      '',
      'Most-imported files (likely shared core):',
      ...hubs.map(([f, c]) => `- ${f} (imported by ${c})`),
    ]
    for (const [d, list] of [...dirs.entries()].sort()) {
      out.push('', `${d}/`)
      const links = new Map<string, number>()
      for (const f of list) {
        const bits: string[] = []
        if (f.routes.length) bits.push(`routes: ${f.routes.join(', ')}`)
        if (symbolsPerFile > 0 && f.symbols.length) {
          bits.push(`exports: ${f.symbols.slice(0, symbolsPerFile).join(', ')}`)
        }
        const name = f.path.slice(f.path.lastIndexOf('/') + 1)
        out.push(`- ${name}${bits.length ? ` | ${bits.join(' | ')}` : ''}`)
        for (const i of f.imports) {
          const to = dirname(i)
          if (to !== d) links.set(to, (links.get(to) ?? 0) + 1)
        }
      }
      const top = [...links.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5)
      if (top.length) out.push(`  imports from: ${top.map(([t, c]) => `${t}/ (${c})`).join(', ')}`)
    }

    return out.join('\n')
  }

  for (const n of [6, 3, 0]) {
    const text = build(n)
    if (text.length <= budget) return text
  }

  return build(0).slice(0, budget)
}
