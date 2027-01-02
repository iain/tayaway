import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SCRIPT = join(import.meta.dirname, 'check-cache-version.sh')
const GIT_ENV = {
  PATH: process.env.PATH,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
}

interface Files {
  version: number
  shape: string
}

function git(repo: string, ...args: string[]) {
  execFileSync('git', args, { cwd: repo, env: GIT_ENV })
}

function commit(repo: string, files: Files) {
  writeFileSync(join(repo, 'frontend/src/api/poolDb.ts'), `const CACHE_VERSION = ${files.version}\n`)
  writeFileSync(join(repo, 'frontend/src/types/pool.ts'), files.shape)
  git(repo, 'add', '.')
  git(repo, 'commit', '--quiet', '--message', 'Change')
}

// Runs the guard on a repo with these commits, and then what `change` did to it
function check(
  commits: Files[],
  env: Record<string, string>,
  change: (repo: string) => void = () => {}
) {
  const repo = mkdtempSync(join(tmpdir(), 'check-cache-version-'))
  try {
    mkdirSync(join(repo, 'frontend/src/api'), { recursive: true })
    mkdirSync(join(repo, 'frontend/src/types'), { recursive: true })
    git(repo, 'init', '--quiet', '--initial-branch=feature')
    for (const files of commits) {
      commit(repo, files)
    }
    change(repo)
    return spawnSync('sh', [SCRIPT], { cwd: repo, env: { ...GIT_ENV, ...env }, encoding: 'utf8' })
  } finally {
    rmSync(repo, { recursive: true })
  }
}

test('fails in CI when there is nothing to compare with', () => {
  const result = check([{ version: 1, shape: 'a' }], { CI: 'true' })

  assert.equal(result.status, 1)
  assert.match(result.stderr, /main is missing/)
})

test('has nothing to say on a machine without the base branch', () => {
  const result = check([{ version: 1, shape: 'a' }], {})

  assert.equal(result.status, 0)
})

test('fails when the shape changed but the version did not', () => {
  const result = check(
    [
      { version: 1, shape: 'a' },
      { version: 1, shape: 'b' },
    ],
    { CI: 'true', CACHE_VERSION_CHECK_BASE: 'HEAD^1' }
  )

  assert.equal(result.status, 1)
  assert.match(result.stderr, /frontend\/src\/types\/pool\.ts/)
})

test('passes when the version went up with the shape', () => {
  const result = check(
    [
      { version: 1, shape: 'a' },
      { version: 2, shape: 'b' },
    ],
    { CI: 'true', CACHE_VERSION_CHECK_BASE: 'HEAD^1' }
  )

  assert.equal(result.status, 0)
})

test('fails when a file with the shape moved but the version did not go up', () => {
  const result = check([{ version: 1, shape: 'a' }], { CACHE_VERSION_CHECK_BASE: 'HEAD^1' }, (repo) => {
    git(repo, 'mv', 'frontend/src/types/pool.ts', 'frontend/src/types/objects.ts')
    git(repo, 'commit', '--quiet', '--message', 'Move')
  })

  assert.equal(result.status, 1)
  assert.match(result.stderr, /frontend\/src\/types\/pool\.ts/)
})

test('fails when it cannot compare with the base', () => {
  const result = check([{ version: 1, shape: 'a' }], { CACHE_VERSION_CHECK_BASE: 'unrelated' }, (repo) => {
    git(repo, 'branch', 'unrelated')
    git(repo, 'switch', '--quiet', '--orphan', 'other')
    mkdirSync(join(repo, 'frontend/src/api'), { recursive: true })
    mkdirSync(join(repo, 'frontend/src/types'), { recursive: true })
    commit(repo, { version: 1, shape: 'b' })
  })

  assert.notEqual(result.status, 0)
})

test('passes when the version went up in a file that moved', () => {
  const result = check([{ version: 1, shape: 'a' }], { CACHE_VERSION_CHECK_BASE: 'HEAD^1' }, (repo) => {
    git(repo, 'mv', 'frontend/src/api/poolDb.ts', 'frontend/src/types/poolDb.ts')
    writeFileSync(join(repo, 'frontend/src/types/poolDb.ts'), 'const CACHE_VERSION = 2\n')
    git(repo, 'commit', '--quiet', '--all', '--message', 'Move')
  })

  assert.equal(result.status, 0)
})
