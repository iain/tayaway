import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { compile } from 'tailwindcss'
import { expect, it } from 'vitest'

const SRC = import.meta.dirname
const COLOR_UTILITY =
  /(?<![\w-])(?:bg|text|border|outline|ring|ring-offset|inset-ring|divide|fill|stroke|accent|caret|placeholder|decoration|shadow)-[a-z][a-z0-9-]*(?![\w-])/g

// SVG attributes, a CSS property and words in comments
const NOT_UTILITIES = new Set([
  'stroke-width',
  'stroke-linecap',
  'stroke-linejoin',
  'border-radius',
  'text-entry',
  'text-length',
])

function sourceFiles(): string[] {
  return readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter(
    (file) => /\.(vue|ts)$/.test(file) && !/\.(spec|sim)\.ts$/.test(file)
  )
}

async function loadStylesheet(id: string, base: string) {
  const path =
    id === 'tailwindcss'
      ? resolve(SRC, '../node_modules/tailwindcss/index.css')
      : resolve(base, id)
  return { path, base: dirname(path), content: readFileSync(path, 'utf8') }
}

// Tailwind silently skips a class it doesn't know, so a color without a token
// in style.css just doesn't show
it('uses only utilities that Tailwind generates something for', async () => {
  const { build } = await compile(
    readFileSync(join(SRC, 'style.css'), 'utf8'),
    {
      base: SRC,
      loadStylesheet,
    }
  )
  let css = build([])
  const known = new Set(NOT_UTILITIES)

  const unknown: string[] = []
  for (const file of sourceFiles()) {
    const used = readFileSync(join(SRC, file), 'utf8').match(COLOR_UTILITY)
    for (const utility of new Set(used)) {
      // `build` returns everything so far, so only a new one changes it
      const withUtility = build([utility])
      if (withUtility !== css) {
        known.add(utility)
      } else if (!known.has(utility)) {
        unknown.push(`${file}: ${utility}`)
      }
      css = withUtility
    }
  }

  expect(unknown).toEqual([])
})
