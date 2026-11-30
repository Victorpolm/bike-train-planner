/** Public map records only. Versioned source keys, asynchronous persistence and
 * shared requests avoid downloading a national dataset on every page reload. */
type RecordData = { fetchedAt: string; stale?: boolean };
export type MapCacheStore = { get(key: string): Promise<unknown>; put(key: string, value: unknown): Promise<void> };
const DAY = 86_400_000;
const MEMORY_ENTRIES = 64;
const CLEANUP_RECORDS = 64;
const CLEANUP_INTERVAL_MS = 5 * 60_000;
let database: Promise<IDBDatabase | null> | undefined;
function openDatabase() {
  return database ??= new Promise(resolve => {
    if (typeof indexedDB === "undefined") { resolve(null); return; }
    try {
      const request = indexedDB.open("bike-planner-public-map-v1", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("datasets");
      request.onsuccess = () => resolve(request.result);
      request.onerror = request.onblocked = () => resolve(null);
    } catch { resolve(null); }
  });
}
const persistent: MapCacheStore = {
  async get(key) {
    const db = await openDatabase(); if (!db) return;
    return new Promise(resolve => {
      try {
        const request = db.transaction("datasets").objectStore("datasets").get(key);
        request.onsuccess = () => resolve(request.result); request.onerror = () => resolve(undefined);
      } catch { resolve(undefined); }
    });
  },
  async put(key, value) {
    const db = await openDatabase(); if (!db) return;
    await new Promise<void>(resolve => {
      try {
        const tx = db.transaction("datasets", "readwrite");
        tx.objectStore("datasets").put(value, key);
        tx.oncomplete = tx.onerror = tx.onabort = () => resolve();
      } catch { resolve(); }
    });
    // Housekeeping does not gate the downloaded dataset. A sweep yields between
    // bounded transactions and concurrent triggers share the same sweep.
    if (cleanupAfter !== undefined || Date.now() - cleanupLastRun >= CLEANUP_INTERVAL_MS)
      void purgeRestrictedFacilityCache();
  },
};
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    void promise.then(value => { if (!signal.aborted) resolve(value); }, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}
export function createMapDataCache(store: MapCacheStore = persistent, now = Date.now) {
  const memory = new Map<string, RecordData>();
  const pending = new Map<string, Promise<RecordData>>();
  const remember = (key: string, value: RecordData) => {
    memory.delete(key); memory.set(key, value);
    while (memory.size > MEMORY_ENTRIES) memory.delete(memory.keys().next().value!);
  };
  return async function cached<T extends RecordData>(key: string, signal: AbortSignal,
    valid: (value: unknown) => value is T, load: () => Promise<T>, onUpdate?: (data: T) => void,
    freshnessMs = DAY): Promise<T> {
    signal.throwIfAborted();
    for (const [oldKey, value] of memory) {
      const age = now() - Date.parse(value.fetchedAt);
      if (!Number.isFinite(age) || age < 0 || age > 7 * DAY) memory.delete(oldKey);
    }
    let stored: unknown = memory.get(key);
    if (!stored) try { stored = await untilAborted(store.get(key), signal); } catch { signal.throwIfAborted(); }
    const age = valid(stored) ? now() - Date.parse(stored.fetchedAt) : Infinity;
    const usable = valid(stored) && age >= 0 && age <= 7 * DAY ? stored : undefined;
    if (usable && age < freshnessMs && !usable.stale) { remember(key, usable); return usable; }
    let request = pending.get(key) as Promise<T> | undefined;
    if (!request) {
      // The bounded source request may finish after its first viewer unmounts:
      // subsequent viewers and the persistent cache share that same download.
      request = load().then(async data => {
        if (!valid(data)) throw new Error("Invalid map cache record");
        remember(key, data);
        try { await store.put(key, data); } catch { /* Storage quota/private mode: memory remains useful. */ }
        return data;
      }).finally(() => { if (pending.get(key) === request) pending.delete(key); });
      pending.set(key, request);
    }
    if (usable) {
      void request.then(data => { if (!signal.aborted) onUpdate?.(data); }).catch(() => {});
      return { ...usable, stale: true };
    }
    return untilAborted(request, signal);
  };
}
export const cachedMapData = createMapDataCache();

/** Only this release's recognized disposable public data is retired. A newer
 * tab's future schema or an unfamiliar namespace is preserved. Personal data
 * lives in other stores and is never visited by this maintenance operation. */
export function retirePublicMapRecord(key: string, value: unknown, now = Date.now()): boolean {
  const schema = /^(amenities|parking|facility)-v(\d+):/.exec(key);
  if (!schema) return false;
  const supported = { amenities: 2, parking: 4, facility: 1 }[schema[1]]!;
  const version = Number(schema[2]);
  if (version > supported) return false;
  if (version < supported || /^facility-v1:(sbb|graubuenden)\//.test(key)) return true;
  const fetchedAt = value && typeof value === "object" ? (value as Partial<RecordData>).fetchedAt : undefined;
  const age = typeof fetchedAt === "string" ? now - Date.parse(fetchedAt) : NaN;
  return !Number.isFinite(age) || age < 0 || age > 7 * DAY;
}

let cleanup: Promise<void> | undefined;
let cleanupAfter: IDBValidKey | undefined;
let cleanupLastRun = 0;
/** Preserve the historical startup API while retiring unusable public records.
 * Read/decision/delete occur in one transaction: another tab's newer write
 * cannot be deleted using a stale value observed outside that transaction.
 * Older releases may write old versions again; the next pass retires them.
 * This is housekeeping, not a cross-tab user-initiated clear operation. */
export function purgeRestrictedFacilityCache(): Promise<void> {
  if (cleanup) return cleanup;
  const task = (async () => {
    const db = await openDatabase(); if (!db) return;
    let more = true;
    while (more) {
      more = await new Promise<boolean>(resolve => {
        try {
          const tx = db.transaction("datasets", "readwrite");
          const cursor = tx.objectStore("datasets").openCursor(cleanupAfter === undefined ? undefined : IDBKeyRange.lowerBound(cleanupAfter, true));
          let examined = 0, resume: IDBValidKey | undefined;
          cursor.onsuccess = () => {
            const c = cursor.result; if (!c) return;
            if (retirePublicMapRecord(String(c.key), c.value)) c.delete();
            if (++examined < CLEANUP_RECORDS) c.continue();
            else resume = c.key;
          };
          tx.oncomplete = () => {
            cleanupAfter = resume;
            if (resume === undefined) cleanupLastRun = Date.now();
            resolve(resume !== undefined);
          };
          // Stop on storage failure instead of repeatedly retrying one page.
          tx.onerror = tx.onabort = () => resolve(false);
        } catch { resolve(false); }
      });
      // Even when a page retained every record, automatically reach later keys
      // without waiting for a download or a new page load to resume cleanup.
      if (more) await new Promise(resolve => setTimeout(resolve, 0));
    }
  })().finally(() => { if (cleanup === task) cleanup = undefined; });
  cleanup = task; return task;
}
