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

function commit(repo: string, files: Files) {
  writeFileSync(join(repo, 'frontend/src/api/poolDb.ts'), `const CACHE_VERSION = ${files.version}\n`)
  writeFileSync(join(repo, 'frontend/src/types/pool.ts'), files.shape)
  execFileSync('git', ['add', '.'], { cwd: repo, env: GIT_ENV })
  execFileSync('git', ['commit', '--quiet', '--message', 'Change'], { cwd: repo, env: GIT_ENV })
}

// Runs the guard on the last of these commits, against the one before it
function check(commits: Files[], env: Record<string, string>) {
  const repo = mkdtempSync(join(tmpdir(), 'check-cache-version-'))
  try {
    mkdirSync(join(repo, 'frontend/src/api'), { recursive: true })
    mkdirSync(join(repo, 'frontend/src/types'), { recursive: true })
    execFileSync('git', ['init', '--quiet', '--initial-branch=feature'], { cwd: repo, env: GIT_ENV })
    for (const files of commits) {
      commit(repo, files)
    }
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
