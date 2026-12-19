#!/usr/bin/env node
/**
 * Builds the hook each plugin carries: `runner/src/hook.js` and the
 * runner's modules it imports, in one file with no imports but Node's own,
 * written to `claude/hook.mjs` and `codex/hook.mjs` — `.mjs`, so every
 * Node from 20 reads it as a module. The plugins are
 * installed on their own, without the runner beside them, and the cleaning
 * a step goes through (`stream.js`, `mask.js`) is the runner's own code,
 * not a copy that drifts from it: `runner/test/hook.test.js` fails when a
 * built file is not what this would write now.
 *
 *   node agent-plugin/build.mjs           write both
 *   node agent-plugin/build.mjs --check   say which are out of date, and fail
 *
 * Plain Node, no dependencies, and no bundler: each module becomes a
 * function that returns what it exports, in the order they import each
 * other, and its imports become reads of those. It understands the forms
 * the runner's source uses — `import { a, b as c } from '…'` and
 * `export function | async function | class | const | let` — and stops on
 * any other, rather than write a file that does something else.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
export const ENTRY = resolve(HERE, '../runner/src/hook.js')
export const OUTPUTS = [join(HERE, 'claude/hook.mjs'), join(HERE, 'codex/hook.mjs')]

const IMPORT = /^import\s*\{([^}]*)\}\s*from\s*'([^']+)'\s*;?[ \t]*$/gm
const EXPORT = /^export (async function|function|class|const|let) ([A-Za-z_$][\w$]*)/gm

const names = (list) =>
  list
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const m = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(s)
      if (!m) throw new Error(`cannot read the import ${s}`)
      return m[2] ? `${m[1]}: ${m[2]}` : m[1]
    })

/** The bundle's text: the same input always gives the same bytes. */
export function bundle(entry = ENTRY) {
  const root = dirname(entry)
  const order = []
  const seen = new Map()
  const builtins = new Set()

  function load(file) {
    if (seen.has(file)) {
      if (seen.get(file) === null) throw new Error(`${relative(root, file)} imports itself through another module`)
      return seen.get(file)
    }
    seen.set(file, null)
    let src = readFileSync(file, 'utf8').replace(/^#!.*\n/, '')
    const reads = []
    src = src.replace(IMPORT, (_, list, from) => {
      if (from.startsWith('node:')) {
        builtins.add(from)
        reads.push(`const { ${names(list).join(', ')} } = ${builtinVar(from)}`)
      } else if (from.startsWith('./') || from.startsWith('../')) {
        const dep = load(resolve(dirname(file), from))
        reads.push(`const { ${names(list).join(', ')} } = ${dep}`)
      } else throw new Error(`${relative(root, file)} imports ${from}, which is not the runner's own nor Node's`)
      return ''
    })
    if (/^\s*import\b/m.test(src.replace(/\/\*[\s\S]*?\*\//g, '')))
      throw new Error(`${relative(root, file)} has an import this build does not understand`)
    const exported = []
    src = src.replace(EXPORT, (_, kind, name) => {
      exported.push(name)
      return `${kind} ${name}`
    })
    if (/^export\b/m.test(src)) throw new Error(`${relative(root, file)} has an export this build does not understand`)
    const id = `__${relative(root, file).replace(/[^A-Za-z0-9]/g, '_')}`
    order.push(
      `/* ---- runner/src/${relative(root, file)} */\nconst ${id} = (() => {\n${reads.join('\n')}\n${src.trim()}\nreturn { ${exported.join(', ')} }\n})()\n`,
    )
    seen.set(file, id)
    return id
  }

  load(entry)
  const head = [
    '#!/usr/bin/env node',
    "// Built by agent-plugin/build.mjs from the runner's runner/src/hook.js and the modules it imports.",
    '// Do not edit: change the runner and build again (node agent-plugin/build.mjs).',
    ...[...builtins].sort().map((b) => `import * as ${builtinVar(b)} from '${b}'`),
    '',
  ]
  return `${head.join('\n')}\n${order.join('\n')}`
}

function builtinVar(from) {
  return `__${from.replace(/[^A-Za-z0-9]/g, '_')}`
}

/** The built files that are not what `bundle` writes now. */
export function stale() {
  const want = bundle()
  return OUTPUTS.filter((f) => {
    try {
      return readFileSync(f, 'utf8') !== want
    } catch {
      return true
    }
  })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    const out = stale()
    for (const f of out) console.error(`${relative(process.cwd(), f)} is out of date: run node agent-plugin/build.mjs`)
    process.exit(out.length ? 1 : 0)
  }
  const text = bundle()
  for (const f of OUTPUTS) writeFileSync(f, text, { mode: 0o644 })
  console.log(`Built ${OUTPUTS.map((f) => relative(process.cwd(), f)).join(' and ')}.`)
}
