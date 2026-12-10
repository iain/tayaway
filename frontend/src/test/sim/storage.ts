// What a simulated client keeps across a crash: its IndexedDB databases and
// localStorage, copied into fresh ones for the next start. The crashed
// start keeps the old copies, so code of it still running can't touch what
// the next start reads.
import { IDBFactory } from 'fake-indexeddb'

export type StoreShape = {
  name: string
  keyPath: string | string[] | null
  autoIncrement: boolean
  indexes: {
    name: string
    keyPath: string | string[]
    unique: boolean
    multiEntry: boolean
  }[]
  keys: IDBValidKey[]
  values: unknown[]
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function open(
  factory: IDBFactory,
  name: string,
  version?: number,
  upgrade?: (db: IDBDatabase) => void
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = factory.open(name, version)
    req.onupgradeneeded = () => upgrade?.(req.result)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

export async function readStores(db: IDBDatabase): Promise<StoreShape[]> {
  const names = [...db.objectStoreNames]
  if (names.length === 0) {
    return []
  }
  const transaction = db.transaction(names, 'readonly')
  return Promise.all(
    names.map(async (name) => {
      const store = transaction.objectStore(name)
      const indexes = [...store.indexNames].map((indexName) => {
        const index = store.index(indexName)
        return {
          name: indexName,
          keyPath: index.keyPath,
          unique: index.unique,
          multiEntry: index.multiEntry,
        }
      })
      const [keys, values] = await Promise.all([
        request(store.getAllKeys()),
        request(store.getAll()),
      ])
      return {
        name,
        keyPath: store.keyPath,
        autoIncrement: store.autoIncrement,
        indexes,
        keys,
        values,
      }
    })
  )
}

// One database as JSON: its schema and every record
export type DatabaseDump = {
  name: string
  version: number
  stores: StoreShape[]
}

export async function dumpDatabase(
  factory: IDBFactory,
  name: string
): Promise<DatabaseDump> {
  const db = await open(factory, name)
  const dump = { name, version: db.version, stores: await readStores(db) }
  db.close()
  return dump
}

async function loadDatabase(
  factory: IDBFactory,
  { name, version, stores }: DatabaseDump
): Promise<void> {
  const target = await open(factory, name, version, (db) => {
    for (const shape of stores) {
      const store = db.createObjectStore(shape.name, {
        keyPath: shape.keyPath,
        autoIncrement: shape.autoIncrement,
      })
      for (const index of shape.indexes) {
        store.createIndex(index.name, index.keyPath, {
          unique: index.unique,
          multiEntry: index.multiEntry,
        })
      }
    }
  })
  if (stores.length > 0) {
    const transaction = target.transaction(
      stores.map((shape) => shape.name),
      'readwrite'
    )
    for (const shape of stores) {
      const store = transaction.objectStore(shape.name)
      shape.values.forEach((value, i) => {
        if (shape.keyPath === null) {
          store.put(value, shape.keys[i])
        } else {
          store.put(value)
        }
      })
    }
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error)
    })
  }
  target.close()
}

// Every database the factory holds, as it stands once the transactions
// already running finish
export async function dumpIndexedDb(
  factory: IDBFactory
): Promise<DatabaseDump[]> {
  const dumps: DatabaseDump[] = []
  for (const { name } of await factory.databases()) {
    if (name) {
      dumps.push(await dumpDatabase(factory, name))
    }
  }
  return dumps
}

// A fresh factory holding the given databases
export async function loadIndexedDb(
  dumps: DatabaseDump[]
): Promise<IDBFactory> {
  const factory = new IDBFactory()
  for (const dump of dumps) {
    await loadDatabase(factory, dump)
  }
  return factory
}

// A copy of every database the factory holds (a crash may or may not have
// let running transactions commit; either is a possible outcome).
// Databases named in `except` are left out, as the browser evicting them
// would.
export async function copyIndexedDb(
  from: IDBFactory,
  except: string[] = []
): Promise<IDBFactory> {
  const dumps = await dumpIndexedDb(from)
  return loadIndexedDb(dumps.filter((dump) => !except.includes(dump.name)))
}

// A Storage holding the given entries
export function memoryStorage(entries: [string, string][] = []): Storage {
  const store = new Map(entries)
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, String(value))
    },
    removeItem: (key: string) => {
      store.delete(key)
    },
    clear: () => store.clear(),
    key: (index: number) => [...store.keys()][index] ?? null,
    get length() {
      return store.size
    },
  }
}

export function storageEntries(storage: Storage): [string, string][] {
  const entries: [string, string][] = []
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i)!
    entries.push([key, storage.getItem(key)!])
  }
  return entries
}
