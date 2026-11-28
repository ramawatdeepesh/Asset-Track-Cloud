/**
 * In-memory IndexedDB, Storage Quota & LocalStorage shim for Node automated tests.
 * Accurately mirrors IDBObjectStore requests, onupgradeneeded, tx.oncomplete, and QuotaExceededError.
 */

interface StoreRecord {
  data: Map<IDBValidKey, unknown>;
}

interface DatabaseRecord {
  version: number;
  stores: Map<string, StoreRecord>;
}

let databases = new Map<string, DatabaseRecord>();
let simulatedQuotaBytes: number | null = null;

export function setSimulatedQuotaBytes(maxBytes: number | null): void {
  simulatedQuotaBytes = maxBytes;
}

export function resetMockIndexedDbState(): void {
  databases = new Map<string, DatabaseRecord>();
  simulatedQuotaBytes = null;
}

export function estimateMockUsedBytes(): number {
  let total = 0;
  for (const db of databases.values()) {
    for (const store of db.stores.values()) {
      for (const val of store.data.values()) {
        try {
          total += JSON.stringify(val)?.length ?? 0;
        } catch {
          total += 64;
        }
      }
    }
  }
  return total;
}

export function readRawMockIndexedDbRecord(
  dbName: string,
  storeName: string,
  key: IDBValidKey
): unknown {
  return databases.get(dbName)?.stores.get(storeName)?.data.get(key);
}

export function writeRawMockIndexedDbRecord(
  dbName: string,
  storeName: string,
  key: IDBValidKey,
  value: unknown,
  version = 1
): void {
  let db = databases.get(dbName);
  if (!db) {
    db = { version, stores: new Map() };
    databases.set(dbName, db);
  }
  let store = db.stores.get(storeName);
  if (!store) {
    store = { data: new Map() };
    db.stores.set(storeName, store);
  }
  store.data.set(key, structuredClone(value));
}

function makeDomException(name: string, message: string): Error {
  const err = new Error(message);
  err.name = name;
  return err;
}

function makeStringList(names: Iterable<string>) {
  const arr = Array.from(names);
  return {
    length: arr.length,
    contains: (name: string) => arr.includes(name),
    item: (idx: number) => arr[idx] ?? null,
    [Symbol.iterator]: () => arr[Symbol.iterator](),
  } as unknown as DOMStringList;
}

export function createMockIDBFactory(): IDBFactory {
  return {
    open(name: string, version = 1) {
      const openReq: Record<string, unknown> = {
        result: null,
        error: null,
        transaction: null,
        readyState: 'pending',
        onsuccess: null,
        onerror: null,
        onupgradeneeded: null,
        onblocked: null,
      };

      queueMicrotask(() => {
        let dbRec = databases.get(name);
        const isUpgrade = !dbRec || dbRec.version < version;
        if (!dbRec) {
          dbRec = { version, stores: new Map() };
          databases.set(name, dbRec);
        }

        const dbHandle: Record<string, unknown> = {
          name,
          get version() {
            return dbRec!.version;
          },
          get objectStoreNames() {
            return makeStringList(dbRec!.stores.keys());
          },
          close() {},
          createObjectStore(storeName: string) {
            if (!dbRec!.stores.has(storeName)) {
              dbRec!.stores.set(storeName, { data: new Map() });
            }
            return { name: storeName };
          },
          deleteObjectStore(storeName: string) {
            dbRec!.stores.delete(storeName);
          },
          transaction(storeNames: string | string[], mode: IDBTransactionMode = 'readonly') {
            const names = Array.isArray(storeNames) ? storeNames : [storeNames];
            let scheduled = false;
            let aborted = false;

            const tx: Record<string, unknown> = {
              mode,
              error: null,
              oncomplete: null,
              onerror: null,
              onabort: null,
              abort() {
                aborted = true;
                queueMicrotask(() => {
                  if (typeof tx.onabort === 'function') {
                    (tx.onabort as (e: Event) => void)({ target: tx } as unknown as Event);
                  }
                });
              },
              objectStore(storeName: string) {
                if (!names.includes(storeName) || !dbRec!.stores.has(storeName)) {
                  throw makeDomException(
                    'NotFoundError',
                    `Object store "${storeName}" not found`
                  );
                }
                const storeRec = dbRec!.stores.get(storeName)!;

                const scheduleComplete = () => {
                  if (scheduled || aborted) return;
                  scheduled = true;
                  queueMicrotask(() => {
                    queueMicrotask(() => {
                      if (!aborted && typeof tx.oncomplete === 'function') {
                        (tx.oncomplete as (e: Event) => void)({ target: tx } as unknown as Event);
                      }
                    });
                  });
                };

                const runRequest = <T,>(fn: () => T) => {
                  const req: Record<string, unknown> = {
                    result: undefined,
                    error: null,
                    onsuccess: null,
                    onerror: null,
                  };
                  queueMicrotask(() => {
                    if (aborted) return;
                    try {
                      req.result = fn();
                      if (typeof req.onsuccess === 'function') {
                        (req.onsuccess as (e: Event) => void)({ target: req } as unknown as Event);
                      }
                      scheduleComplete();
                    } catch (err) {
                      req.error = err;
                      tx.error = err;
                      aborted = true;
                      if (typeof req.onerror === 'function') {
                        (req.onerror as (e: Event) => void)({ target: req } as unknown as Event);
                      }
                      if (typeof tx.onerror === 'function') {
                        (tx.onerror as (e: Event) => void)({ target: tx } as unknown as Event);
                      }
                    }
                  });
                  return req as unknown as IDBRequest<T>;
                };

                return {
                  get(key: IDBValidKey) {
                    return runRequest(() => {
                      const val = storeRec.data.get(key);
                      return val === undefined ? undefined : structuredClone(val);
                    });
                  },
                  put(value: unknown, key?: IDBValidKey) {
                    return runRequest(() => {
                      if (mode === 'readonly') {
                        throw makeDomException('ReadOnlyError', 'Transaction is readonly');
                      }
                      const resolvedKey =
                        key ??
                        ((value as { id?: IDBValidKey } | null)?.id ?? 'unknown');
                      const payloadSize = JSON.stringify(value)?.length ?? 64;
                      if (
                        simulatedQuotaBytes !== null &&
                        estimateMockUsedBytes() + payloadSize > simulatedQuotaBytes
                      ) {
                        throw makeDomException(
                          'QuotaExceededError',
                          'Simulated device storage quota exceeded'
                        );
                      }
                      storeRec.data.set(resolvedKey, structuredClone(value));
                      return resolvedKey;
                    });
                  },
                  delete(key: IDBValidKey) {
                    return runRequest(() => {
                      if (mode === 'readonly') {
                        throw makeDomException('ReadOnlyError', 'Transaction is readonly');
                      }
                      storeRec.data.delete(key);
                      return undefined;
                    });
                  },
                  getAllKeys() {
                    return runRequest(() => Array.from(storeRec.data.keys()));
                  },
                  clear() {
                    return runRequest(() => {
                      if (mode === 'readonly') {
                        throw makeDomException('ReadOnlyError', 'Transaction is readonly');
                      }
                      storeRec.data.clear();
                      return undefined;
                    });
                  },
                } as unknown as IDBObjectStore;
              },
            };
            return tx as unknown as IDBTransaction;
          },
        };

        openReq.result = dbHandle;
        if (isUpgrade) {
          dbRec.version = version;
          if (typeof openReq.onupgradeneeded === 'function') {
            (openReq.onupgradeneeded as (e: IDBVersionChangeEvent) => void)({
              target: openReq,
            } as unknown as IDBVersionChangeEvent);
          }
        }
        openReq.readyState = 'done';
        if (typeof openReq.onsuccess === 'function') {
          (openReq.onsuccess as (e: Event) => void)({ target: openReq } as unknown as Event);
        }
      });

      return openReq as unknown as IDBOpenDBRequest;
    },
    deleteDatabase(name: string) {
      const req: Record<string, unknown> = {
        onsuccess: null,
        onerror: null,
      };
      queueMicrotask(() => {
        databases.delete(name);
        if (typeof req.onsuccess === 'function') {
          (req.onsuccess as (e: Event) => void)({ target: req } as unknown as Event);
        }
      });
      return req as unknown as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;
}

export function createMockStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    key: (idx: number) => Array.from(store.keys())[idx] ?? null,
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, val: string) => {
      store.set(key, String(val));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  };
}

export function installMockBrowserEnvironment(): { localStorage: Storage } {
  resetMockIndexedDbState();
  const idb = createMockIDBFactory();
  const localStorage = createMockStorage();

  Object.defineProperty(globalThis, 'indexedDB', {
    value: idb,
    configurable: true,
    writable: true,
  });

  Object.defineProperty(globalThis, 'window', {
    value: {
      localStorage,
      indexedDB: idb,
      isSecureContext: true,
      self: globalThis,
      top: globalThis,
    },
    configurable: true,
    writable: true,
  });

  Object.defineProperty(globalThis, 'navigator', {
    value: {
      storage: {
        estimate: async () => ({
          usage: estimateMockUsedBytes(),
          quota: simulatedQuotaBytes ?? 100 * 1024 * 1024,
        }),
      },
    },
    configurable: true,
    writable: true,
  });

  return { localStorage };
}
