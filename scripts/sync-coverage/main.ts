// Prints the Sync Engine v2 coverage report: every guarantee and scenario in
// doc/sync/spec.md with its status, based on the latest results each test
// runner wrote to tmp/sync-coverage/ and, for IDs no test settles, the code-read
// annotations in doc/sync/inventory.md. Exits non-zero when a test or an
// annotation points at an ID it may not use. See doc/sync/spec.md, Coverage.
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  buildReport,
  formatReport,
  parseInventory,
  parseSpec,
  readEvilution,
  readPlaywright,
  readRspec,
  readStryker,
  readVitest,
} from './report.ts'
import type { MutatedUnit, TestResult } from './report.ts'

const root = fileURLToPath(new URL('../../', import.meta.url))

const SOURCES = [
  { file: 'rspec.json', read: readRspec, command: "mise run '//backend:test'" },
  { file: 'vitest.json', read: (json: never) => readVitest(json, root), command: "mise run '//frontend:test'" },
  { file: 'vitest-sim.json', read: (json: never) => readVitest(json, root), command: "mise run '//frontend:sim'" },
  { file: 'playwright.json', read: readPlaywright, command: 'mise run e2e' },
]

const MUTATION_SOURCES = [
  { file: 'evilution.json', read: (json: never) => readEvilution(json, root), command: "mise run '//backend:mutation' <files>" },
  { file: 'stryker.json', read: readStryker, command: "mise run '//frontend:mutation'" },
]

const spec = parseSpec(readFileSync(`${root}doc/sync/spec.md`, 'utf8'))
const annotations = parseInventory(readFileSync(`${root}doc/sync/inventory.md`, 'utf8'))
const results: TestResult[] = []
const missing: string[] = []

for (const source of SOURCES) {
  const path = `${root}tmp/sync-coverage/${source.file}`
  if (existsSync(path)) {
    results.push(...source.read(JSON.parse(readFileSync(path, 'utf8'))))
  } else {
    missing.push(`- No ${source.file} yet: run \`${source.command}\``)
  }
}

const mutations: MutatedUnit[] = []
for (const source of MUTATION_SOURCES) {
  const path = `${root}tmp/sync-coverage/${source.file}`
  if (existsSync(path)) {
    mutations.push(...source.read(JSON.parse(readFileSync(path, 'utf8'))))
  } else {
    missing.push(`- No ${source.file} yet: run \`${source.command}\``)
  }
}

const report = buildReport(spec, results, annotations, mutations)
console.log(formatReport(report))
if (missing.length > 0) {
  console.log(['## Missing results', '', ...missing, ''].join('\n'))
}
process.exitCode = report.errors.length > 0 ? 1 : 0
