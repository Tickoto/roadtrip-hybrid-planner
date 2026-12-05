// Tiny IndexedDB key/value cache with an in-memory fallback.
const mem = new Map<string, unknown>();
let dbP: Promise<IDBDatabase | null> | null = null;

function db(): Promise<IDBDatabase | null> {
  if (dbP) return dbP;
  dbP = new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null);
      const req = indexedDB.open('roadtrip-cache', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('kv');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbP;
}

export async function cacheGet<T>(key: string): Promise<T | undefined> {
  if (mem.has(key)) return mem.get(key) as T;
  const d = await db();
  if (!d) return undefined;
  return new Promise((resolve) => {
    try {
      const r = d.transaction('kv').objectStore('kv').get(key);
      r.onsuccess = () => {
        if (r.result !== undefined) mem.set(key, r.result);
        resolve(r.result as T | undefined);
      };
      r.onerror = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
}

export async function cachePut(key: string, val: unknown): Promise<void> {
  mem.set(key, val);
  const d = await db();
  if (!d) return;
  try {
    d.transaction('kv', 'readwrite').objectStore('kv').put(val, key);
  } catch {
    /* quota or private mode: memory cache still works */
  }
}

export async function cacheClear(): Promise<void> {
  mem.clear();
  const d = await db();
  if (!d) return;
  try {
    d.transaction('kv', 'readwrite').objectStore('kv').clear();
  } catch {
    /* ignore */
  }
}
