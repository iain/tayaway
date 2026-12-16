import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { buildReport, formatReport, parseInventory, parseSpec, readEvilution, readPlaywright, readRspec, readStryker, readVitest } from './report.ts'
import type { Annotation, SpecEntry, TestResult } from './report.ts'

describe('parseSpec', () => {
  it('finds principles, guarantees and scenarios defined by headings', () => {
    const markdown = [
      '#### SYNC-P-1: The network is optional',
      'Body text mentioning SYNC-G-999 inline.',
      '#### SYNC-G-302: Catch-up sync misses nothing',
      '#### SYNC-S-001: Shopping without signal',
    ].join('\n')

    assert.deepEqual(parseSpec(markdown), [
      { id: 'SYNC-P-1', kind: 'principle', title: 'The network is optional', retired: false },
      { id: 'SYNC-G-302', kind: 'guarantee', title: 'Catch-up sync misses nothing', retired: false },
      { id: 'SYNC-S-001', kind: 'scenario', title: 'Shopping without signal', retired: false },
    ])
  })

  it('marks an entry retired when its section says so', () => {
    const markdown = [
      '#### SYNC-G-101: Old guarantee',
      '',
      'Status: retired. Replaced by SYNC-G-102.',
      '#### SYNC-G-102: New guarantee',
      'Mentions Status: retired only in passing.',
    ].join('\n')

    assert.deepEqual(
      parseSpec(markdown).map((entry) => [entry.id, entry.retired]),
      [
        ['SYNC-G-101', true],
        ['SYNC-G-102', false],
      ],
    )
  })
})

describe('parseInventory', () => {
  it('reads one annotation per table row that starts with a spec ID', () => {
    const markdown = [
      '# Inventory',
      '',
      '| ID | Status | Workstream | Meets | Evidence |',
      '|---|---|---|---|---|',
      '| SYNC-G-103 | Not met | Local storage and users | none | Session expiry clears the queue (bug #11) |',
      '| SYNC-G-201 | Believed met | Initial sync | 1, 3, 5 | Pages render from the pool |',
      '',
      'Prose mentioning | SYNC-G-999 | in a pipe is ignored.',
    ].join('\n')

    assert.deepEqual(parseInventory(markdown), [
      { id: 'SYNC-G-103', status: 'Not met', workstream: 'Local storage and users', meets: [], evidence: 'Session expiry clears the queue (bug #11)' },
      { id: 'SYNC-G-201', status: 'Believed met', workstream: 'Initial sync', meets: [1, 3, 5], evidence: 'Pages render from the pool' },
    ])
  })
})

describe('readVitest', () => {
  it('reads tagged IDs and outcomes, treating the known-gap tag as an expected failure', () => {
    const json = {
      testResults: [
        {
          assertionResults: [
            { fullName: '[SYNC-G-101] queue [SYNC-G-102] survives reload', status: 'passed', tags: [] },
            { fullName: '[SYNC-G-403] clears pending on confirmation', status: 'passed', tags: ['known-gap'] },
            { fullName: '[SYNC-G-404] fixed but still marked', status: 'failed', tags: ['known-gap'] },
            { fullName: 'untagged test', status: 'passed', tags: [] },
            { fullName: '[SYNC-G-105] skipped', status: 'skipped', tags: [] },
          ],
        },
      ],
    }

    assert.deepEqual(readVitest(json), [
      { runner: 'vitest', name: '[SYNC-G-101] queue [SYNC-G-102] survives reload', ids: ['SYNC-G-101', 'SYNC-G-102'], propertyIds: [], outcome: 'passed' },
      { runner: 'vitest', name: '[SYNC-G-403] clears pending on confirmation', ids: ['SYNC-G-403'], propertyIds: [], outcome: 'known-gap' },
      { runner: 'vitest', name: '[SYNC-G-404] fixed but still marked', ids: ['SYNC-G-404'], propertyIds: [], outcome: 'failed' },
      { runner: 'vitest', name: '[SYNC-G-105] skipped', ids: ['SYNC-G-105'], propertyIds: [], outcome: 'skipped' },
    ])
  })
})

describe('property tags', () => {
  it('marks the IDs a test checks as a property, in every runner', () => {
    const vitest = readVitest({
      testResults: [{ assertionResults: [{ fullName: '[SYNC-G-301 property] [SYNC-G-302] clients converge', status: 'passed', tags: [] }] }],
    })
    const rspec = readRspec({
      examples: [{ full_description: '[SYNC-G-315 property] reset equals catch-up', status: 'passed', pending_message: null }],
    })
    const playwright = readPlaywright({
      suites: [{ title: 'f.spec.ts', specs: [{ title: '[SYNC-G-312 property] redelivery', tags: [], tests: [{ expectedStatus: 'passed', status: 'expected' }] }] }],
    })

    assert.deepEqual(
      [...vitest, ...rspec, ...playwright].map((r) => [r.ids, r.propertyIds]),
      [
        [['SYNC-G-301', 'SYNC-G-302'], ['SYNC-G-301']],
        [['SYNC-G-315'], ['SYNC-G-315']],
        [['SYNC-G-312'], ['SYNC-G-312']],
      ],
    )
  })
})

describe('test files', () => {
  it('records each test result’s file relative to the repository', () => {
    const rspec = readRspec({
      examples: [{ full_description: '[SYNC-G-302] late rows', file_path: './spec/services/sync/pull_spec.rb', status: 'passed', pending_message: null }],
    })
    const vitest = readVitest(
      { testResults: [{ name: '/repo/frontend/src/stores/websocket.spec.ts', assertionResults: [{ fullName: '[SYNC-G-312] redelivery', status: 'passed', tags: [] }] }] },
      '/repo/',
    )

    assert.deepEqual(
      [...rspec, ...vitest].map((r) => r.file),
      ['backend/spec/services/sync/pull_spec.rb', 'frontend/src/stores/websocket.spec.ts'],
    )
  })
})

describe('test IDs', () => {
  it('names each Vitest test as Stryker does: its file, then its describe titles and title', () => {
    const vitest = readVitest(
      {
        testResults: [
          {
            name: '/repo/frontend/src/stores/websocket.spec.ts',
            assertionResults: [
              {
                fullName: 'websocket reconnect [SYNC-G-312] redelivery',
                ancestorTitles: ['websocket', 'reconnect'],
                title: '[SYNC-G-312] redelivery',
                status: 'passed',
                tags: [],
              },
            ],
          },
        ],
      },
      '/repo/',
    )

    assert.deepEqual(
      vitest.map((r) => r.testId),
      ['frontend/src/stores/websocket.spec.ts::websocket > reconnect > [SYNC-G-312] redelivery'],
    )
  })
})

describe('readEvilution', () => {
  it('lists each mutated method with the examples that killed its mutants and its unexplained survivors', () => {
    const json = {
      subjects: [
        { file: 'lib/sync_mutation.rb' },
        { file: 'lib/sync_mutation.rb' },
        { file: 'lib/sync_overwrites.rb' },
      ],
      killed: [
        { file: 'lib/sync_mutation.rb', unit: 'SyncMutation.call', killing_test: '/repo/backend/spec/routes/sync_mutation_spec.rb[1:2]' },
        { file: 'lib/sync_mutation.rb', unit: 'SyncMutation.call', killing_test: '/repo/backend/spec/services/sync/pull_spec.rb[1:1:3]' },
        { file: 'lib/sync_mutation.rb', unit: 'SyncMutation.record', killing_test: '/repo/backend/spec/services/sync/pull_spec.rb[1:1:4]' },
        { file: 'lib/sync_overwrites.rb', unit: 'SyncOverwrites.call', killing_test: '/repo/backend/spec/lib/sync_overwrites_spec.rb[2:1]' },
      ],
      timed_out: [{ file: 'lib/sync_overwrites.rb', unit: 'SyncOverwrites.call' }],
      survived: [{ file: 'lib/sync_mutation.rb', unit: 'SyncMutation.call' }],
      uncovered: [{ file: 'lib/sync_mutation.rb', unit: 'SyncMutation.record' }],
    }

    assert.deepEqual(readEvilution(json, '/repo/'), [
      {
        file: 'backend/lib/sync_mutation.rb',
        unit: 'SyncMutation.call',
        killedBy: [
          'backend/spec/routes/sync_mutation_spec.rb',
          'backend/spec/routes/sync_mutation_spec.rb[1:2]',
          'backend/spec/services/sync/pull_spec.rb',
          'backend/spec/services/sync/pull_spec.rb[1:1:3]',
        ],
        survivors: 1,
      },
      { file: 'backend/lib/sync_mutation.rb', unit: 'SyncMutation.record', killedBy: ['backend/spec/services/sync/pull_spec.rb', 'backend/spec/services/sync/pull_spec.rb[1:1:4]'], survivors: 1 },
      { file: 'backend/lib/sync_overwrites.rb', unit: 'SyncOverwrites.call', killedBy: ['backend/spec/lib/sync_overwrites_spec.rb', 'backend/spec/lib/sync_overwrites_spec.rb[2:1]'], survivors: 0 },
    ])
  })
  // evilution names only the first example to kill each mutant, so every
  // example in that spec file shares the credit for the code it reached
  it('credits the spec file of the example that killed a mutant', () => {
    const json = {
      killed: [{ file: 'lib/x.rb', unit: 'X.call', killing_test: '/repo/backend/spec/lib/x_spec.rb[1:2]' }],
      survived: [],
      uncovered: [],
    }

    assert.deepEqual(readEvilution(json, '/repo/')[0]!.killedBy, ['backend/spec/lib/x_spec.rb', 'backend/spec/lib/x_spec.rb[1:2]'])
  })
})

describe('readStryker', () => {
  it('lists each mutated function with the tests that killed its mutants and its unexplained survivors', () => {
    const json = {
      files: {
        'src/api/poolDb.ts': {
          mutants: [
            { status: 'Killed', killedBy: ['0'], unit: 'save' },
            { status: 'Killed', killedBy: ['2'], unit: 'save' },
            { status: 'Timeout', killedBy: ['1'], unit: 'remove' },
            { status: 'Survived', unit: 'save' },
            { status: 'NoCoverage', unit: 'remove' },
            { status: 'Ignored', unit: 'remove' },
          ],
        },
        'src/stores/websocket.ts': { mutants: [{ status: 'Killed', killedBy: ['1'] }] },
      },
      testFiles: {
        'src/api/poolDb.spec.ts': {
          tests: [
            { id: '0', name: 'poolDb > saves' },
            { id: '2', name: 'poolDb > saves again' },
          ],
        },
        'src/stores/websocket.spec.ts': { tests: [{ id: '1', name: 'websocket > removes' }] },
      },
    }

    assert.deepEqual(readStryker(json), [
      {
        file: 'frontend/src/api/poolDb.ts',
        unit: 'save',
        killedBy: ['frontend/src/api/poolDb.spec.ts::poolDb > saves', 'frontend/src/api/poolDb.spec.ts::poolDb > saves again'],
        survivors: 1,
      },
      { file: 'frontend/src/api/poolDb.ts', unit: 'remove', killedBy: ['frontend/src/stores/websocket.spec.ts::websocket > removes'], survivors: 1 },
      // Mutants without a unit, from a report the post-processor hasn't seen, count for the whole file
      { file: 'frontend/src/stores/websocket.ts', unit: '', killedBy: ['frontend/src/stores/websocket.spec.ts::websocket > removes'], survivors: 0 },
    ])
  })
})

describe('readRspec', () => {
  it('reads tagged IDs and outcomes, treating a "Known gap" pending as an expected failure', () => {
    const json = {
      examples: [
        { full_description: 'Sync [SYNC-G-302] returns rows committed late', status: 'passed', pending_message: null },
        { full_description: '[SYNC-G-309] resets on unknown cursor', status: 'pending', pending_message: 'Known gap' },
        { full_description: '[SYNC-G-310] temporarily skipped', status: 'pending', pending_message: 'Temporarily skipped with xit' },
        { full_description: '[SYNC-G-311] broken', status: 'failed', pending_message: null },
        { full_description: 'untagged', status: 'passed', pending_message: null },
      ],
    }

    assert.deepEqual(readRspec(json), [
      { runner: 'rspec', name: 'Sync [SYNC-G-302] returns rows committed late', ids: ['SYNC-G-302'], propertyIds: [], outcome: 'passed' },
      { runner: 'rspec', name: '[SYNC-G-309] resets on unknown cursor', ids: ['SYNC-G-309'], propertyIds: [], outcome: 'known-gap' },
      { runner: 'rspec', name: '[SYNC-G-310] temporarily skipped', ids: ['SYNC-G-310'], propertyIds: [], outcome: 'skipped' },
      { runner: 'rspec', name: '[SYNC-G-311] broken', ids: ['SYNC-G-311'], propertyIds: [], outcome: 'failed' },
    ])
  })
})

describe('readRspec example ids', () => {
  it('names each example as evilution names the one that killed a mutant', () => {
    const json = {
      examples: [
        {
          id: './spec/services/sync/pull_spec.rb[1:1:3]',
          full_description: 'Sync::Pull [SYNC-G-302] returns rows committed late',
          status: 'passed',
          pending_message: null,
          file_path: './spec/services/sync/pull_spec.rb',
        },
      ],
    }

    assert.deepEqual(
      readRspec(json).map((result) => result.testId),
      ['backend/spec/services/sync/pull_spec.rb[1:1:3]'],
    )
  })
})

describe('readPlaywright', () => {
  it('reads IDs from nested titles and tags, treating test.fail() as an expected failure', () => {
    const json = {
      suites: [
        {
          title: 'shopping.spec.ts',
          specs: [],
          suites: [
            {
              title: '[SYNC-S-001] Shopping without signal',
              specs: [
                {
                  title: 'combines both lists',
                  tags: ['SYNC-G-503'],
                  tests: [
                    { projectName: 'chromium', expectedStatus: 'passed', status: 'expected' },
                    { projectName: 'impaired', expectedStatus: 'passed', status: 'expected' },
                  ],
                },
                { title: '[SYNC-G-404] known gap', tags: [], tests: [{ projectName: 'chromium', expectedStatus: 'failed', status: 'expected' }] },
                { title: '[SYNC-G-405] fixed gap', tags: [], tests: [{ projectName: 'chromium', expectedStatus: 'failed', status: 'unexpected' }] },
                { title: '[SYNC-G-406] retried', tags: [], tests: [{ projectName: 'chromium', expectedStatus: 'passed', status: 'flaky' }] },
                { title: '[SYNC-G-407] skipped', tags: [], tests: [{ projectName: 'chromium', expectedStatus: 'skipped', status: 'skipped' }] },
              ],
            },
          ],
        },
      ],
    }

    assert.deepEqual(readPlaywright(json), [
      { runner: 'playwright', name: '[SYNC-S-001] Shopping without signal combines both lists', ids: ['SYNC-S-001', 'SYNC-G-503'], propertyIds: [], outcome: 'passed', project: 'chromium' },
      { runner: 'playwright', name: '[SYNC-S-001] Shopping without signal combines both lists', ids: ['SYNC-S-001', 'SYNC-G-503'], propertyIds: [], outcome: 'passed', project: 'impaired' },
      { runner: 'playwright', name: '[SYNC-S-001] Shopping without signal [SYNC-G-404] known gap', ids: ['SYNC-S-001', 'SYNC-G-404'], propertyIds: [], outcome: 'known-gap', project: 'chromium' },
      { runner: 'playwright', name: '[SYNC-S-001] Shopping without signal [SYNC-G-405] fixed gap', ids: ['SYNC-S-001', 'SYNC-G-405'], propertyIds: [], outcome: 'failed', project: 'chromium' },
      { runner: 'playwright', name: '[SYNC-S-001] Shopping without signal [SYNC-G-406] retried', ids: ['SYNC-S-001', 'SYNC-G-406'], propertyIds: [], outcome: 'passed', project: 'chromium' },
      { runner: 'playwright', name: '[SYNC-S-001] Shopping without signal [SYNC-G-407] skipped', ids: ['SYNC-S-001', 'SYNC-G-407'], propertyIds: [], outcome: 'skipped', project: 'chromium' },
    ])
  })
})

function guarantee(id: string): SpecEntry {
  return { id, kind: 'guarantee', title: `Title of ${id}`, retired: false }
}

function annotation(id: string, status: string, workstream = 'Queue', meets: number[] = []): Annotation {
  return { id, status, workstream, meets, evidence: `evidence for ${id}` }
}

function result(ids: string[], outcome: TestResult['outcome'], runner: TestResult['runner'] = 'vitest'): TestResult {
  return { runner, name: `test of ${ids.join(' ')}`, ids, propertyIds: [], outcome }
}

function inProject(test: TestResult, project: string): TestResult {
  return { ...test, project }
}

function propertyResult(ids: string[], outcome: TestResult['outcome'] = 'passed'): TestResult {
  return { runner: 'vitest', name: `property test of ${ids.join(' ')}`, ids, propertyIds: ids, outcome }
}

// Every test in TEST_FILE killed mutants in a file with no survivors: point 4
const TEST_FILE = 'frontend/src/a.spec.ts'
const CLEAN_MUTATIONS = [{ file: 'frontend/src/a.ts', unit: 'a', killedBy: [TEST_FILE], survivors: 0 }]

function inTestFile(test: TestResult): TestResult {
  return { ...test, file: TEST_FILE }
}

describe('buildReport: point 4 from mutation testing', () => {
  it('grants a guarantee point 4 when its tests killed mutants and every method they killed in has no survivors', () => {
    const spec = ['SYNC-G-1101', 'SYNC-G-1102', 'SYNC-G-1103', 'SYNC-G-1104'].map(guarantee)
    const results = [
      { ...result(['SYNC-G-1101'], 'passed'), file: 'backend/spec/a_spec.rb' },
      { ...result(['SYNC-G-1102'], 'passed'), file: 'backend/spec/b_spec.rb' },
      { ...result(['SYNC-G-1103'], 'passed'), file: 'backend/spec/c_spec.rb' },
      { ...result(['SYNC-G-1104'], 'passed'), file: 'backend/spec/c_spec.rb' },
    ]
    const annotations = [
      annotation('SYNC-G-1101', 'Believed met', 'Queue', [1, 5]),
      annotation('SYNC-G-1102', 'Believed met', 'Queue', [1, 5]),
      annotation('SYNC-G-1103', 'Believed met', 'Queue', [1, 5]),
      annotation('SYNC-G-1104', 'Believed met', 'Queue', [1, 4, 5]),
    ]
    const mutations = [
      { file: 'backend/lib/x.rb', unit: 'X.call', killedBy: ['backend/spec/a_spec.rb', 'backend/spec/b_spec.rb'], survivors: 0 },
      { file: 'backend/lib/y.rb', unit: 'Y.call', killedBy: ['backend/spec/b_spec.rb'], survivors: 2 },
    ]

    const report = buildReport(spec, results, annotations, mutations)

    assert.deepEqual(
      report.entries.map((entry) => [entry.id, entry.status, entry.missing]),
      [
        ['SYNC-G-1101', 'covered', []],
        ['SYNC-G-1102', 'probed', [4]],
        ['SYNC-G-1103', 'probed', [4]],
        ['SYNC-G-1104', 'probed', [4]],
      ],
    )
    assert.deepEqual(report.errors, ['inventory: SYNC-G-1104 claims point 4, which a guarantee gets from mutation testing; leave it out of Meets'])
  })
  it('ignores survivors in methods its tests killed no mutant in, even in a file they did', () => {
    const spec = ['SYNC-G-1101', 'SYNC-G-1102'].map(guarantee)
    const results = [
      { ...result(['SYNC-G-1101'], 'passed'), file: 'backend/spec/a_spec.rb' },
      { ...result(['SYNC-G-1102'], 'passed'), file: 'backend/spec/b_spec.rb' },
    ]
    const annotations = [annotation('SYNC-G-1101', 'Believed met', 'Queue', [1, 5]), annotation('SYNC-G-1102', 'Believed met', 'Queue', [1, 5])]
    const mutations = [
      { file: 'backend/lib/x.rb', unit: 'X.full', killedBy: ['backend/spec/a_spec.rb'], survivors: 0 },
      { file: 'backend/lib/x.rb', unit: 'X.checksum', killedBy: ['backend/spec/b_spec.rb'], survivors: 3 },
    ]

    const entries = buildReport(spec, results, annotations, mutations).entries.map((entry) => [entry.id, entry.status, entry.missing])

    assert.deepEqual(entries, [
      ['SYNC-G-1101', 'covered', []],
      ['SYNC-G-1102', 'probed', [4]],
    ])
  })

  // Stryker names every test that killed a mutant, so a guarantee answers
  // for the code its own tests exercise, not its whole test file's
  it('credits a mutant to the test that killed it where the tool names one', () => {
    const spec = ['SYNC-G-1101', 'SYNC-G-1102'].map(guarantee)
    const results = [
      { ...result(['SYNC-G-1101'], 'passed'), file: 'frontend/src/q.spec.ts', testId: 'frontend/src/q.spec.ts::queue > digests' },
      { ...result(['SYNC-G-1102'], 'passed'), file: 'frontend/src/q.spec.ts', testId: 'frontend/src/q.spec.ts::queue > retries' },
    ]
    const annotations = [annotation('SYNC-G-1101', 'Believed met', 'Queue', [1, 5]), annotation('SYNC-G-1102', 'Believed met', 'Queue', [1, 5])]
    const mutations = [
      { file: 'frontend/src/q.ts', unit: 'digest', killedBy: ['frontend/src/q.spec.ts::queue > digests'], survivors: 0 },
      { file: 'frontend/src/q.ts', unit: 'retry', killedBy: ['frontend/src/q.spec.ts::queue > retries'], survivors: 2 },
    ]

    const entries = buildReport(spec, results, annotations, mutations).entries.map((entry) => [entry.id, entry.status, entry.missing])

    assert.deepEqual(entries, [
      ['SYNC-G-1101', 'covered', []],
      ['SYNC-G-1102', 'probed', [4]],
    ])
  })
})

describe('formatReport: mutation testing', () => {
  it('lists every mutated file with its survivors, most first', () => {
    const mutations = [
      { file: 'backend/lib/x.rb', unit: 'X.call', killedBy: [], survivors: 0 },
      { file: 'frontend/src/a.ts', unit: 'a', killedBy: [], survivors: 3 },
      { file: 'backend/lib/y.rb', unit: 'Y.call', killedBy: [], survivors: 5 },
      { file: 'backend/lib/y.rb', unit: 'Y.other', killedBy: [], survivors: 7 },
    ]

    const text = formatReport(buildReport([], [], [], mutations))

    assert.match(text, /## Mutation testing\n\n\| File \| Survivors \|\n\|---\|---\|\n\| backend\/lib\/y\.rb \| 12 \|\n\| frontend\/src\/a\.ts \| 3 \|\n\| backend\/lib\/x\.rb \| 0 \|\n/)
  })
})

describe('buildReport: the coverage bar', () => {
  it('counts a guarantee covered only with all five points, point 2 from a passing property test', () => {
    const spec = ['SYNC-G-101', 'SYNC-G-102', 'SYNC-G-103', 'SYNC-G-104'].map(guarantee)
    const results = [
      result(['SYNC-G-101'], 'passed'),
      propertyResult(['SYNC-G-102']),
      propertyResult(['SYNC-G-103']),
      propertyResult(['SYNC-G-104'], 'skipped'),
      result(['SYNC-G-104'], 'passed'),
    ].map(inTestFile)
    const annotations = [
      annotation('SYNC-G-101', 'Believed met', 'Queue', [1, 3, 5]),
      annotation('SYNC-G-102', 'Believed met', 'Queue', [1, 3, 5]),
      annotation('SYNC-G-103', 'Believed met', 'Queue', [1, 3]),
      annotation('SYNC-G-104', 'Believed met', 'Queue', [1, 3, 5]),
    ]

    const entries = buildReport(spec, results, annotations, CLEAN_MUTATIONS).entries.map((entry) => [entry.id, entry.status, entry.missing])

    assert.deepEqual(entries, [
      ['SYNC-G-101', 'probed', [2]],
      ['SYNC-G-102', 'covered', []],
      ['SYNC-G-103', 'probed', [5]],
      ['SYNC-G-104', 'probed', [2]],
    ])
  })

  it('counts a scenario covered with points 1 and 4 and an end-to-end test passing normally and impaired', () => {
    const spec: SpecEntry[] = [
      { id: 'SYNC-S-001', kind: 'scenario', title: 'Shopping', retired: false },
      { id: 'SYNC-S-002', kind: 'scenario', title: 'Editing', retired: false },
    ]
    const results = [
      inProject(result(['SYNC-S-001'], 'passed', 'playwright'), 'chromium'),
      inProject(result(['SYNC-S-001'], 'passed', 'playwright'), 'impaired'),
      inProject(result(['SYNC-S-002'], 'passed', 'playwright'), 'chromium'),
    ]
    const annotations = [annotation('SYNC-S-001', 'Believed met', 'Queue', [1, 4]), annotation('SYNC-S-002', 'Believed met', 'Queue', [1, 4])]

    const entries = buildReport(spec, results, annotations).entries.map((entry) => [entry.id, entry.status, entry.missing])

    assert.deepEqual(entries, [
      ['SYNC-S-001', 'covered', []],
      ['SYNC-S-002', 'probed', [3]],
    ])
  })

  it('takes a scenario\'s point 3 from the impairment profile, not from the inventory', () => {
    const spec: SpecEntry[] = [{ id: 'SYNC-S-001', kind: 'scenario', title: 'Shopping', retired: false }]
    const results = [inProject(result(['SYNC-S-001'], 'passed', 'playwright'), 'chromium')]
    const annotations = [annotation('SYNC-S-001', 'Believed met', 'Queue', [1, 3, 4])]

    const entries = buildReport(spec, results, annotations).entries.map((entry) => [entry.id, entry.missing])

    assert.deepEqual(entries, [['SYNC-S-001', [3]]])
  })

  it('holds transparency and operations guarantees to points 1, 4 and 5', () => {
    const spec = ['SYNC-G-1010', 'SYNC-G-1103', 'SYNC-G-910'].map(guarantee)
    const results = [result(['SYNC-G-1010'], 'passed'), result(['SYNC-G-1103'], 'passed'), result(['SYNC-G-910'], 'passed')].map(inTestFile)
    const annotations = ['SYNC-G-1010', 'SYNC-G-1103', 'SYNC-G-910'].map((id) => annotation(id, 'Believed met', 'Queue', [1, 5]))

    const entries = buildReport(spec, results, annotations, CLEAN_MUTATIONS).entries.map((entry) => [entry.id, entry.status, entry.missing])

    assert.deepEqual(entries, [
      ['SYNC-G-1010', 'covered', []],
      ['SYNC-G-1103', 'covered', []],
      ['SYNC-G-910', 'probed', [2, 3]],
    ])
  })

  it('reports point 2 claimed without a property test, and points outside 1 to 5', () => {
    const spec = ['SYNC-G-101', 'SYNC-G-102'].map(guarantee)
    const annotations = [annotation('SYNC-G-101', 'Believed met', 'Queue', [1, 2]), annotation('SYNC-G-102', 'Believed met', 'Queue', [1, 7, Number.NaN])]

    assert.deepEqual(buildReport(spec, [result(['SYNC-G-101'], 'passed')], annotations).errors, [
      'inventory: SYNC-G-101 claims point 2 without a passing property test',
      'inventory: SYNC-G-102 lists points other than 1 to 5 in Meets; use a list like "1, 3" or none',
    ])
  })
})

describe('buildReport', () => {
  it('gives each guarantee one status: failing over known gap over passing tests, then its annotation', () => {
    const spec = ['SYNC-G-101', 'SYNC-G-102', 'SYNC-G-103', 'SYNC-G-104', 'SYNC-G-105'].map(guarantee)
    const results = [
      result(['SYNC-G-101'], 'passed'),
      result(['SYNC-G-102'], 'passed'),
      result(['SYNC-G-102'], 'known-gap'),
      result(['SYNC-G-103'], 'known-gap'),
      result(['SYNC-G-103'], 'failed'),
      result(['SYNC-G-104'], 'skipped'),
    ]

    const statuses = buildReport(spec, results).entries.map((entry) => [entry.id, entry.status])

    assert.deepEqual(statuses, [
      ['SYNC-G-101', 'probed'],
      ['SYNC-G-102', 'known-gap'],
      ['SYNC-G-103', 'failing'],
      ['SYNC-G-104', 'unknown'],
      ['SYNC-G-105', 'unknown'],
    ])
  })
  it('uses the annotation for an ID without test results, and keeps its workstream either way', () => {
    const spec = ['SYNC-G-101', 'SYNC-G-102', 'SYNC-G-103', 'SYNC-G-104'].map(guarantee)
    const annotations = [
      annotation('SYNC-G-101', 'Believed met', 'Queue'),
      annotation('SYNC-G-102', 'Not met', 'Queue'),
      annotation('SYNC-G-103', 'Unknown', 'Visibility'),
    ]
    const results = [result(['SYNC-G-101'], 'known-gap')]

    const entries = buildReport(spec, results, annotations).entries.map((entry) => [entry.id, entry.status, entry.workstream])

    assert.deepEqual(entries, [
      ['SYNC-G-101', 'known-gap', 'Queue'],
      ['SYNC-G-102', 'not-met', 'Queue'],
      ['SYNC-G-103', 'unknown', 'Visibility'],
      ['SYNC-G-104', 'unknown', null],
    ])
  })
  it('reports annotations for undefined, retired, principle or duplicate IDs, and unknown statuses', () => {
    const spec: SpecEntry[] = [
      guarantee('SYNC-G-101'),
      { id: 'SYNC-G-102', kind: 'guarantee', title: 'Old', retired: true },
      { id: 'SYNC-P-7', kind: 'principle', title: 'Order from the server', retired: false },
    ]
    const annotations = [
      annotation('SYNC-G-999', 'Not met'),
      annotation('SYNC-G-102', 'Not met'),
      annotation('SYNC-P-7', 'Not met'),
      annotation('SYNC-G-101', 'Probably fine'),
      annotation('SYNC-G-101', 'Not met'),
    ]

    assert.deepEqual(buildReport(spec, [], annotations).errors, [
      'inventory: SYNC-G-999 is not defined in the spec',
      'inventory: SYNC-G-102 is retired',
      'inventory: principle SYNC-P-7 is not a coverage target',
      'inventory: SYNC-G-101 has unknown status "Probably fine"; use Believed met, Not met or Unknown',
      'inventory: SYNC-G-101 is listed more than once',
    ])
  })
  it('counts only end-to-end tests for scenarios and reports scenario tags elsewhere', () => {
    const spec: SpecEntry[] = [{ id: 'SYNC-S-001', kind: 'scenario', title: 'Shopping', retired: false }]
    const results = [result(['SYNC-S-001'], 'failed', 'vitest'), result(['SYNC-S-001'], 'known-gap', 'playwright')]

    const report = buildReport(spec, results)

    assert.deepEqual(
      report.entries.map((entry) => [entry.id, entry.status]),
      [['SYNC-S-001', 'known-gap']],
    )
    assert.deepEqual(report.errors, [
      'test of SYNC-S-001 (vitest): scenario SYNC-S-001 can only be covered by an end-to-end test',
    ])
  })
  it('reports tags that point at unknown, retired or principle IDs', () => {
    const spec: SpecEntry[] = [
      { id: 'SYNC-P-7', kind: 'principle', title: 'Order from the server', retired: false },
      { id: 'SYNC-G-101', kind: 'guarantee', title: 'Old', retired: true },
    ]
    const results = [result(['SYNC-G-999', 'SYNC-G-101', 'SYNC-P-7'], 'passed')]

    assert.deepEqual(buildReport(spec, results).errors, [
      'test of SYNC-G-999 SYNC-G-101 SYNC-P-7 (vitest): SYNC-G-999 is not defined in the spec',
      'test of SYNC-G-999 SYNC-G-101 SYNC-P-7 (vitest): SYNC-G-101 is retired',
      'test of SYNC-G-999 SYNC-G-101 SYNC-P-7 (vitest): principle SYNC-P-7 is not a coverage target; tag the guarantees that realise it',
    ])
  })
})

describe('formatReport', () => {
  it('summarises counts and open gaps per workstream, lists IDs per status with tests or evidence, and lists errors', () => {
    const spec = ['SYNC-G-101', 'SYNC-G-102', 'SYNC-G-103', 'SYNC-G-104'].map(guarantee)
    const results = [
      result(['SYNC-G-101'], 'passed'),
      result(['SYNC-G-102'], 'known-gap', 'rspec'),
      result(['SYNC-G-999'], 'passed'),
    ]
    const annotations = [annotation('SYNC-G-102', 'Not met', 'Queue'), annotation('SYNC-G-103', 'Not met', 'Visibility')]

    assert.equal(
      formatReport(buildReport(spec, results, annotations)),
      [
        '# Sync Engine v2 coverage',
        '',
        '| Status | Count |',
        '|---|---|',
        '| Failing | 0 |',
        '| Known gap | 1 |',
        '| Not met | 1 |',
        '| Unknown | 1 |',
        '| Believed met | 0 |',
        '| Probed | 1 |',
        '| Covered | 0 |',
        '',
        '## Open gaps by workstream',
        '',
        '| Workstream | Failing | Known gap | Not met | Unknown | Probed |',
        '|---|---|---|---|---|---|',
        '| Queue | 0 | 1 | 0 | 0 | 0 |',
        '| Visibility | 0 | 0 | 1 | 0 | 0 |',
        '| Unassigned | 0 | 0 | 0 | 1 | 1 |',
        '',
        '## Known gap',
        '',
        '- **SYNC-G-102** Title of SYNC-G-102 (Queue)',
        '  - test of SYNC-G-102 (rspec)',
        '',
        '## Not met',
        '',
        '- **SYNC-G-103** Title of SYNC-G-103 (Visibility)',
        '  - evidence for SYNC-G-103',
        '',
        '## Unknown',
        '',
        '- **SYNC-G-104** Title of SYNC-G-104',
        '',
        '## Probed',
        '',
        '- **SYNC-G-101** Title of SYNC-G-101; missing points 1, 2, 3, 4, 5 of the data-safety bar',
        '  - test of SYNC-G-101 (vitest)',
        '',
        '## Errors',
        '',
        '- test of SYNC-G-999 (vitest): SYNC-G-999 is not defined in the spec',
        '',
      ].join('\n'),
    )
  })
})
