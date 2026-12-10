// Names the function each mutant in Stryker's JSON report sits in, as
// `unit`, so the coverage report can credit point 4 per function rather than
// per file (doc/sync/test-framework.md). The Ruby counterpart is units.rb.
//
//   node scripts/sync-coverage/units.ts tmp/sync-coverage/stryker.json
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import type * as TypeScript from 'typescript'

const frontend = fileURLToPath(new URL('../../frontend/', import.meta.url))
const ts: typeof TypeScript = createRequire(`${frontend}package.json`)('typescript')

const TOP_LEVEL = '(top level)'

function isFunction(node: TypeScript.Node): boolean {
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
    return true
  } else if (ts.isCallExpression(node)) {
    // defineStore('id', () => { … }) and the like
    return node.arguments.some(isFunction)
  } else {
    return false
  }
}

function nameOf(node: TypeScript.Node): string | undefined {
  if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isClassDeclaration(node)) && node.name) {
    return node.name.getText()
  } else if ((ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node)) && node.initializer && isFunction(node.initializer)) {
    return node.name.getText()
  } else {
    return undefined
  }
}

// The named functions around a position, outermost first, joined by dots
// ("useWebSocketStore.connect"). Line and column count from 1, as Stryker's do.
export function unitAt(source: string, line: number, column: number): string {
  const file = ts.createSourceFile('unit.ts', source, ts.ScriptTarget.Latest, true)
  const position = file.getPositionOfLineAndCharacter(line - 1, column - 1)
  const names: string[] = []
  const visit = (node: TypeScript.Node): void => {
    if (node.getStart(file) <= position && position < node.getEnd()) {
      const name = nameOf(node)
      if (name) {
        names.push(name)
      }
      ts.forEachChild(node, visit)
    }
  }
  ts.forEachChild(file, visit)
  if (names.length > 0) {
    return names.join('.')
  } else {
    return TOP_LEVEL
  }
}

type StrykerReport = {
  files: Record<string, { source?: string; mutants: { unit?: string; location: { start: { line: number; column: number } } }[] }>
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const reportPath = process.argv[2]
  const report: StrykerReport = JSON.parse(readFileSync(reportPath, 'utf8'))
  for (const [file, { source, mutants }] of Object.entries(report.files)) {
    const text = source ?? readFileSync(`${frontend}${file}`, 'utf8')
    for (const mutant of mutants) {
      mutant.unit = unitAt(text, mutant.location.start.line, mutant.location.start.column)
    }
  }
  writeFileSync(reportPath, JSON.stringify(report))
}
