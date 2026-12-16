import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { unitAt } from './units.ts'

const SOURCE = `const LIMIT = 5

export async function save(items: string[]) {
  return items.slice(0, LIMIT)
}

export const useStore = defineStore('store', () => {
  const count = ref(0)
  function connect() {
    count.value += 1
  }
  const reset = () => {
    count.value = 0
  }
  return { connect, reset }
})
`

describe('unitAt', () => {
  it('names the chain of named functions around a position', () => {
    assert.equal(unitAt(SOURCE, 4, 10), 'save')
    assert.equal(unitAt(SOURCE, 10, 5), 'useStore.connect')
    assert.equal(unitAt(SOURCE, 13, 5), 'useStore.reset')
    assert.equal(unitAt(SOURCE, 8, 9), 'useStore')
  })

  it('puts code outside every function in the top level', () => {
    assert.equal(unitAt(SOURCE, 1, 15), '(top level)')
  })
})
