export type SpecEntry = {
  id: string
  kind: 'principle' | 'guarantee' | 'scenario'
  title: string
  retired: boolean
}

const HEADING = /^#### (SYNC-([PGS])-\d+): (.+)$/
const RETIRED = /^Status: retired\b/

const KINDS = {
  P: 'principle',
  G: 'guarantee',
  S: 'scenario',
} as const

export function parseSpec(markdown: string): SpecEntry[] {
  const entries: SpecEntry[] = []
  for (const line of markdown.split('\n')) {
    const match = HEADING.exec(line)
    const current = entries.at(-1)
    if (match) {
      const [, id, letter, title] = match
      entries.push({ id, kind: KINDS[letter as keyof typeof KINDS], title, retired: false })
    } else if (current && RETIRED.test(line)) {
      current.retired = true
    }
  }
  return entries
}

export type Annotation = {
  id: string
  status: string
  workstream: string
  // The points of "What counts as covered" (spec.md) a reviewer judged met
  meets: number[]
  evidence: string
}

const INVENTORY_ROW = /^\|\s*(SYNC-[PGS]-\d+)\s*\|(.*)\|\s*$/

// Rows of the table in doc/sync/inventory.md: | ID | Status | Workstream | Meets | Evidence |
export function parseInventory(markdown: string): Annotation[] {
  const annotations: Annotation[] = []
  for (const line of markdown.split('\n')) {
    const match = INVENTORY_ROW.exec(line)
    if (match) {
      const [status = '', workstream = '', meets = '', evidence = ''] = match[2].split('|').map((cell) => cell.trim())
      annotations.push({ id: match[1], status, workstream, meets: parsePoints(meets), evidence })
    }
  }
  return annotations
}

// "1, 3, 5" or "none"; anything else becomes NaN, which buildReport reports
function parsePoints(cell: string): number[] {
  if (cell === 'none') {
    return []
  } else {
    return cell.split(',').map((point) => Number(point.trim()) || Number.NaN)
  }
}

export type Outcome = 'passed' | 'known-gap' | 'failed' | 'skipped'

export type TestResult = {
  runner: 'rspec' | 'vitest' | 'playwright'
  name: string
  ids: string[]
  // The IDs this test checks as a property, across generated histories
  // (`[SYNC-G-301 property]`), rather than with one example
  propertyIds: string[]
  outcome: Outcome
  // Relative to the repository, e.g. backend/spec/services/sync/pull_spec.rb
  file?: string
  // The Playwright project it ran in: IMPAIRED_PROJECT for the impairment profile
  project?: string
  // The test itself, as a mutation tool that names killing tests credits
  // it: `<file>::<describe titles and title, joined by " > ">`
  testId?: string
}

// Leaves `file` out when the runner didn't say
function fileOf(file: string | undefined): { file?: string } {
  if (file) {
    return { file }
  } else {
    return {}
  }
}

function relativeTo(root: string, path: string): string {
  if (root !== '' && path.startsWith(root)) {
    return path.slice(root.length)
  } else {
    return path
  }
}

const TAGGED_ID = /SYNC-[PGS]-\d+/g
const PROPERTY_TAG = /\[(SYNC-[PGS]-\d+) property\]/g

export function idsIn(name: string): string[] {
  return [...new Set(name.match(TAGGED_ID) ?? [])]
}

export function propertyIdsIn(name: string): string[] {
  return [...new Set([...name.matchAll(PROPERTY_TAG)].map((match) => match[1]))]
}

type VitestJson = {
  testResults: {
    name?: string
    assertionResults: { fullName: string; ancestorTitles?: string[]; title?: string; status: string; tags?: string[] }[]
  }[]
}

// The name Stryker gives a Vitest test, after its file
function testIdOf(file: string | undefined, ancestorTitles: string[] | undefined, title: string | undefined): { testId?: string } {
  if (file && title !== undefined) {
    return { testId: `${file}::${[...(ancestorTitles ?? []), title].join(' > ')}` }
  } else {
    return {}
  }
}

// A test tagged `known-gap` runs with `fails: true` (see frontend/vitest.config.ts),
// so Vitest reports it as passed while the gap is still there.
function vitestOutcome(status: string, tags: string[]): Outcome {
  if (status === 'failed') {
    return 'failed'
  } else if (status === 'passed' && tags.includes('known-gap')) {
    return 'known-gap'
  } else if (status === 'passed') {
    return 'passed'
  } else {
    return 'skipped'
  }
}

// Vitest names each file by its absolute path; `root` is the repository's
export function readVitest(json: VitestJson, root = ''): TestResult[] {
  return json.testResults
    .flatMap((file) =>
      file.assertionResults.map((test) => ({
        runner: 'vitest' as const,
        name: test.fullName,
        ids: idsIn(test.fullName),
        propertyIds: propertyIdsIn(test.fullName),
        outcome: vitestOutcome(test.status, test.tags ?? []),
        ...fileOf(file.name && relativeTo(root, file.name)),
        ...testIdOf(file.name && relativeTo(root, file.name), test.ancestorTitles, test.title),
      })),
    )
    .filter((result) => result.ids.length > 0)
}

type RspecJson = {
  examples: { id?: string; full_description: string; file_path?: string; status: string; pending_message: string | null }[]
}

// `known_gap: true` metadata becomes `pending: "Known gap"` (see backend/spec/support/sync_coverage.rb):
// RSpec runs the example and reports it as pending only while it still fails.
export const RSPEC_KNOWN_GAP_MESSAGE = 'Known gap'

function rspecOutcome(status: string, pendingMessage: string | null): Outcome {
  if (status === 'passed') {
    return 'passed'
  } else if (status === 'failed') {
    return 'failed'
  } else if (pendingMessage === RSPEC_KNOWN_GAP_MESSAGE) {
    return 'known-gap'
  } else {
    return 'skipped'
  }
}

// As evilution names the example that killed a mutant
function exampleIdOf(id: string | undefined): { testId?: string } {
  if (id) {
    return { testId: id.replace(/^\.\//, 'backend/') }
  } else {
    return {}
  }
}

export function readRspec(json: RspecJson): TestResult[] {
  return json.examples
    .map((example) => ({
      runner: 'rspec' as const,
      name: example.full_description,
      ids: idsIn(example.full_description),
      propertyIds: propertyIdsIn(example.full_description),
      outcome: rspecOutcome(example.status, example.pending_message),
      ...fileOf(example.file_path?.replace(/^\.\//, 'backend/')),
      ...exampleIdOf(example.id),
    }))
    .filter((result) => result.ids.length > 0)
}

type PlaywrightTest = { projectName?: string; expectedStatus: string; status: string }
type PlaywrightSpec = { title: string; tags: string[]; tests: PlaywrightTest[] }
type PlaywrightSuite = { title: string; specs?: PlaywrightSpec[]; suites?: PlaywrightSuite[] }
type PlaywrightJson = { suites: PlaywrightSuite[] }

// `test.fail()` sets expectedStatus to "failed"; status "expected" then means it still fails.
function playwrightOutcome(test: PlaywrightTest): Outcome {
  if (test.status === 'unexpected') {
    return 'failed'
  } else if (test.status === 'skipped') {
    return 'skipped'
  } else if (test.expectedStatus === 'failed') {
    return 'known-gap'
  } else {
    return 'passed'
  }
}

// The top-level suites are files; their titles are paths, not part of the test name.
function playwrightSpecs(suite: PlaywrightSuite, titles: string[]): TestResult[] {
  const own = (suite.specs ?? []).flatMap((spec) => {
    const name = [...titles, spec.title].join(' ')
    return spec.tests.map((test) => ({
      runner: 'playwright' as const,
      name,
      ids: [...new Set([...idsIn(name), ...spec.tags.flatMap(idsIn)])],
      propertyIds: propertyIdsIn(name),
      outcome: playwrightOutcome(test),
      project: test.projectName,
    }))
  })
  const nested = (suite.suites ?? []).flatMap((child) => playwrightSpecs(child, [...titles, child.title]))
  return [...own, ...nested]
}

export function readPlaywright(json: PlaywrightJson): TestResult[] {
  return json.suites
    .flatMap((file) => playwrightSpecs(file, []))
    .filter((result) => result.ids.length > 0)
}

// A method or function under mutation testing (doc/sync/test-framework.md):
// the test files that killed at least one of its mutants, and how many of
// its mutants no test noticed. Equivalent mutants are disabled in the source
// and never reach the report. `unit` names the method; the mutation tasks
// add it to each mutant (scripts/sync-coverage/units.*), and a mutant
// without one counts for its whole file.
export type MutatedUnit = {
  file: string
  unit: string
  killedBy: string[]
  survivors: number
}

type Mutant = { file: string; unit: string; killedBy: string[]; survived: boolean }

function mutatedUnits(mutants: Mutant[]): MutatedUnit[] {
  const units = new Map<string, MutatedUnit>()
  for (const mutant of mutants) {
    const key = `${mutant.file}\0${mutant.unit}`
    const unit = units.get(key) ?? { file: mutant.file, unit: mutant.unit, killedBy: [], survivors: 0 }
    unit.killedBy = [...new Set([...unit.killedBy, ...mutant.killedBy])].sort()
    if (mutant.survived) {
      unit.survivors += 1
    }
    units.set(key, unit)
  }
  return [...units.values()]
}

type EvilutionMutant = { file: string; unit?: string; killing_test?: string }
type EvilutionJson = {
  killed: EvilutionMutant[]
  timed_out?: EvilutionMutant[]
  survived: EvilutionMutant[]
  uncovered: EvilutionMutant[]
}

// evilution names a killing test by absolute path and example ID, and only
// the first example to kill each mutant, so the whole spec file shares the
// credit for the code it reached; a timeout counts as killed
export function readEvilution(json: EvilutionJson, root = ''): MutatedUnit[] {
  const mutant = (entry: EvilutionMutant, killedBy: string[], survived: boolean): Mutant => ({
    file: `backend/${entry.file}`,
    unit: entry.unit ?? '',
    killedBy,
    survived,
  })
  return mutatedUnits([
    ...json.killed.map((entry) => {
      if (entry.killing_test) {
        const example = relativeTo(root, entry.killing_test)
        return mutant(entry, [example.replace(/\[[\d:]+\]$/, ''), example], false)
      } else {
        return mutant(entry, [], false)
      }
    }),
    ...(json.timed_out ?? []).map((entry) => mutant(entry, [], false)),
    ...[...json.survived, ...json.uncovered].map((entry) => mutant(entry, [], true)),
  ])
}

type StrykerJson = {
  files: Record<string, { mutants: { status: string; killedBy?: string[]; unit?: string }[] }>
  testFiles: Record<string, { tests: { id: string; name: string }[] }>
}

const STRYKER_SURVIVORS = ['Survived', 'NoCoverage']
const STRYKER_IGNORED = ['Ignored']

// Stryker's paths are relative to the frontend; it names every killing
// test, by an ID its test files list with the test's name
export function readStryker(json: StrykerJson): MutatedUnit[] {
  const testOfId = new Map<string, string>()
  for (const [testFile, { tests }] of Object.entries(json.testFiles)) {
    for (const test of tests) {
      testOfId.set(test.id, `frontend/${testFile}::${test.name}`)
    }
  }
  const mutants = Object.entries(json.files).flatMap(([file, { mutants }]) =>
    mutants
      .filter((mutant) => !STRYKER_IGNORED.includes(mutant.status))
      .map((mutant) => ({
        file: `frontend/${file}`,
        unit: mutant.unit ?? '',
        killedBy: (mutant.killedBy ?? []).flatMap((id) => testOfId.get(id) ?? []),
        survived: STRYKER_SURVIVORS.includes(mutant.status),
      })),
  )
  return mutatedUnits(mutants)
}

export type Status = 'failing' | 'known-gap' | 'not-met' | 'unknown' | 'believed-met' | 'probed' | 'covered'

export type ReportEntry = SpecEntry & {
  status: Status
  // Points of "What counts as covered" (spec.md) not yet met
  missing: number[]
  tests: TestResult[]
  workstream: string | null
  evidence: string | null
}

export type Report = { entries: ReportEntry[]; errors: string[]; mutations: MutatedUnit[] }

const ANNOTATED_STATUSES: Record<string, Status> = {
  'Believed met': 'believed-met',
  'Not met': 'not-met',
  Unknown: 'unknown',
}

// The bars of "What counts as covered" (spec.md). Data safety: areas 1xx
// to 9xx, where a gap loses or corrupts data. Transparency (10xx) and
// operations (11xx) report on the engine, so they skip generated histories
// and injected failures.
const ALL_POINTS = [1, 2, 3, 4, 5]
const DATA_SAFETY_POINTS = ALL_POINTS
const REPORTING_POINTS = [1, 4, 5]
const FIRST_REPORTING_AREA = 10
// A scenario's end-to-end test crosses the boundary by definition (5), and
// generated histories (2) don't fit a user flow; its point 3 is the
// impairment profile
const SCENARIO_POINTS = [1, 3, 4]

export type Bar = 'data-safety' | 'reporting' | 'scenario'

export function barOf(entry: SpecEntry): Bar {
  if (entry.kind === 'scenario') {
    return 'scenario'
  } else if (Math.floor(Number(entry.id.split('-')[2]) / 100) >= FIRST_REPORTING_AREA) {
    return 'reporting'
  } else {
    return 'data-safety'
  }
}

const BAR_POINTS: Record<Bar, number[]> = {
  'data-safety': DATA_SAFETY_POINTS,
  reporting: REPORTING_POINTS,
  scenario: SCENARIO_POINTS,
}

function hasPassingProperty(entry: SpecEntry, tests: TestResult[]): boolean {
  return tests.some((test) => test.outcome === 'passed' && test.propertyIds.includes(entry.id))
}

// The code a guarantee's passing tests exercise, as mutation testing saw it:
// every mutated method one of them killed a mutant in, credited to the test
// that killed it (a Vitest test or an RSpec example). Point 4 holds when
// there is such code and none of it has a surviving mutant.
function passesMutationTesting(tests: TestResult[], mutations: MutatedUnit[]): boolean {
  const credited = tests
    .filter((test) => test.outcome === 'passed')
    .flatMap((test) => [test.file ?? [], test.testId ?? []].flat())
  const exercised = mutations.filter((mutated) => mutated.killedBy.some((killer) => credited.includes(killer)))
  return exercised.length > 0 && exercised.every((mutated) => mutated.survivors === 0)
}

// The Playwright project that runs the scenarios under the standing
// impairment profile (playwright.config.ts)
export const IMPAIRED_PROJECT = 'impaired'

// A scenario's point 3: its end-to-end test passes normally and under the
// impairment profile
function passesImpaired(tests: TestResult[]): boolean {
  const passing = tests.filter((test) => test.runner === 'playwright' && test.outcome === 'passed')
  const impaired = passing.some((test) => test.project === IMPAIRED_PROJECT)
  const normally = passing.some((test) => test.project !== IMPAIRED_PROJECT)
  return impaired && normally
}

// A guarantee's points 2 and 4 come from the tests, and a scenario's 3; the
// others from the reviewer's judgement
function reviewerPoints(entry: SpecEntry): number[] {
  if (entry.kind === 'scenario') {
    return [1, 4, 5]
  } else {
    return [1, 3, 5]
  }
}

function missingPoints(entry: SpecEntry, tests: TestResult[], annotation: Annotation | undefined, mutations: MutatedUnit[]): number[] {
  const met = new Set((annotation?.meets ?? []).filter((point) => reviewerPoints(entry).includes(point)))
  if (hasPassingProperty(entry, tests)) met.add(2)
  if (entry.kind === 'guarantee' && passesMutationTesting(tests, mutations)) met.add(4)
  if (entry.kind === 'scenario' && passesImpaired(tests)) met.add(3)
  return BAR_POINTS[barOf(entry)].filter((point) => !met.has(point))
}

// Test results decide; the inventory only speaks for IDs that no test has settled.
function statusOf(tests: TestResult[], annotation: Annotation | undefined, missing: number[]): Status {
  const outcomes = new Set(tests.map((test) => test.outcome))
  if (outcomes.has('failed')) {
    return 'failing'
  } else if (outcomes.has('known-gap')) {
    return 'known-gap'
  } else if (outcomes.has('passed') && missing.length === 0) {
    return 'covered'
  } else if (outcomes.has('passed')) {
    return 'probed'
  } else if (annotation && ANNOTATED_STATUSES[annotation.status]) {
    return ANNOTATED_STATUSES[annotation.status]
  } else {
    return 'unknown'
  }
}

// A scenario is a user-visible flow, so only an end-to-end test can show it works.
function counts(entry: SpecEntry, result: TestResult): boolean {
  if (entry.kind === 'scenario') {
    return result.runner === 'playwright'
  } else {
    return true
  }
}

function tagErrors(spec: SpecEntry[], result: TestResult): string[] {
  const where = `${result.name} (${result.runner})`
  return result.ids.flatMap((id) => {
    const entry = spec.find((candidate) => candidate.id === id)
    if (!entry) {
      return [`${where}: ${id} is not defined in the spec`]
    } else if (entry.retired) {
      return [`${where}: ${id} is retired`]
    } else if (entry.kind === 'principle') {
      return [`${where}: principle ${id} is not a coverage target; tag the guarantees that realise it`]
    } else if (!counts(entry, result)) {
      return [`${where}: scenario ${id} can only be covered by an end-to-end test`]
    } else {
      return []
    }
  })
}

function annotationErrors(spec: SpecEntry[], annotations: Annotation[]): string[] {
  return annotations.flatMap((annotation, index) => {
    const entry = spec.find((candidate) => candidate.id === annotation.id)
    const duplicate = annotations.findIndex((other) => other.id === annotation.id) < index
    if (!entry) {
      return [`inventory: ${annotation.id} is not defined in the spec`]
    } else if (entry.retired) {
      return [`inventory: ${annotation.id} is retired`]
    } else if (entry.kind === 'principle') {
      return [`inventory: principle ${annotation.id} is not a coverage target`]
    } else if (duplicate) {
      return [`inventory: ${annotation.id} is listed more than once`]
    } else if (!ANNOTATED_STATUSES[annotation.status]) {
      return [`inventory: ${annotation.id} has unknown status "${annotation.status}"; use Believed met, Not met or Unknown`]
    } else {
      return []
    }
  })
}

function pointErrors(entry: ReportEntry, annotations: Annotation[]): string[] {
  const annotation = annotations.find((candidate) => candidate.id === entry.id)
  const meets = annotation?.meets ?? []
  const errors: string[] = []
  if (meets.includes(2) && !hasPassingProperty(entry, entry.tests)) {
    errors.push(`inventory: ${entry.id} claims point 2 without a passing property test`)
  }
  if (meets.includes(4) && entry.kind === 'guarantee') {
    errors.push(`inventory: ${entry.id} claims point 4, which a guarantee gets from mutation testing; leave it out of Meets`)
  }
  if (meets.some((point) => !ALL_POINTS.includes(point))) {
    errors.push(`inventory: ${entry.id} lists points other than 1 to 5 in Meets; use a list like "1, 3" or none`)
  }
  return errors
}

export function buildReport(
  spec: SpecEntry[],
  results: TestResult[],
  annotations: Annotation[] = [],
  mutations: MutatedUnit[] = [],
): Report {
  const entries = spec
    .filter((entry) => entry.kind !== 'principle' && !entry.retired)
    .map((entry) => {
      const tests = results.filter((result) => result.ids.includes(entry.id) && counts(entry, result))
      const annotation = annotations.find((candidate) => candidate.id === entry.id)
      const missing = missingPoints(entry, tests, annotation, mutations)
      return {
        ...entry,
        status: statusOf(tests, annotation, missing),
        missing,
        tests,
        workstream: annotation?.workstream || null,
        evidence: annotation?.evidence || null,
      }
    })
  const errors = [
    ...results.flatMap((result) => tagErrors(spec, result)),
    ...annotationErrors(spec, annotations),
    ...entries.flatMap((entry) => pointErrors(entry, annotations)),
  ]
  return { entries, errors, mutations }
}

const STATUS_LABELS: [Status, string][] = [
  ['failing', 'Failing'],
  ['known-gap', 'Known gap'],
  ['not-met', 'Not met'],
  ['unknown', 'Unknown'],
  ['believed-met', 'Believed met'],
  ['probed', 'Probed'],
  ['covered', 'Covered'],
]

const OPEN_STATUSES: Status[] = ['failing', 'known-gap', 'not-met', 'unknown', 'probed']

const UNASSIGNED = 'Unassigned'

function workstreamTable(entries: ReportEntry[]): string[] {
  const open = entries.filter((entry) => OPEN_STATUSES.includes(entry.status))
  const names = [...new Set(open.map((entry) => entry.workstream ?? UNASSIGNED))].sort((a, b) => {
    if (a === UNASSIGNED) {
      return 1
    } else if (b === UNASSIGNED) {
      return -1
    } else {
      return a.localeCompare(b)
    }
  })
  const labels = STATUS_LABELS.filter(([status]) => OPEN_STATUSES.includes(status)).map(([, label]) => label)
  const rows = names.map((name) => {
    const inStream = open.filter((entry) => (entry.workstream ?? UNASSIGNED) === name)
    const cells = OPEN_STATUSES.map((status) => inStream.filter((entry) => entry.status === status).length)
    return `| ${name} | ${cells.join(' | ')} |`
  })
  return [
    '## Open gaps by workstream',
    '',
    `| Workstream | ${labels.join(' | ')} |`,
    `|---|${labels.map(() => '---|').join('')}`,
    ...rows,
    '',
  ]
}

function missingNote(entry: ReportEntry): string {
  if (entry.status === 'probed') {
    return `; missing points ${entry.missing.join(', ')} of the ${barOf(entry)} bar`
  } else {
    return ''
  }
}

function formatEntry(entry: ReportEntry): string[] {
  const workstream = entry.workstream ? ` (${entry.workstream})` : ''
  const heading = `- **${entry.id}** ${entry.title}${workstream}${missingNote(entry)}`
  if (entry.tests.length > 0) {
    return [heading, ...entry.tests.map((test) => `  - ${test.name} (${test.runner})`)]
  } else if (entry.evidence) {
    return [heading, `  - ${entry.evidence}`]
  } else {
    return [heading]
  }
}

function mutationTable(mutations: MutatedUnit[]): string[] {
  const survivorsByFile = new Map<string, number>()
  for (const unit of mutations) {
    survivorsByFile.set(unit.file, (survivorsByFile.get(unit.file) ?? 0) + unit.survivors)
  }
  const rows = [...survivorsByFile]
    .sort((a, b) => b[1] - a[1])
    .map(([file, survivors]) => `| ${file} | ${survivors} |`)
  return ['| File | Survivors |', '|---|---|', ...rows]
}

export function formatReport(report: Report): string {
  const lines = ['# Sync Engine v2 coverage', '', '| Status | Count |', '|---|---|']
  for (const [status, label] of STATUS_LABELS) {
    const count = report.entries.filter((entry) => entry.status === status).length
    lines.push(`| ${label} | ${count} |`)
  }
  lines.push('', ...workstreamTable(report.entries))

  for (const [status, label] of STATUS_LABELS) {
    const entries = report.entries.filter((entry) => entry.status === status)
    if (entries.length > 0) {
      lines.push(`## ${label}`, '', ...entries.flatMap(formatEntry), '')
    }
  }

  if (report.mutations.length > 0) {
    lines.push('## Mutation testing', '', ...mutationTable(report.mutations), '')
  }

  if (report.errors.length > 0) {
    lines.push('## Errors', '', ...report.errors.map((error) => `- ${error}`), '')
  }
  return lines.join('\n')
}
