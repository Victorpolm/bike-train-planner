import assert from "node:assert/strict";
import { it } from "node:test";
import { createMapDataCache, purgeRestrictedFacilityCache, retirePublicMapRecord, type MapCacheStore } from "./mapDataCache.ts";
const NOW = Date.parse("2026-10-09T12:00:00Z"), DAY = 86_400_000;
type Data = { fetchedAt: string; facilities: number[]; stale?: boolean };
const valid = (value: unknown): value is Data => !!value && typeof value === "object" && Array.isArray((value as Data).facilities) && Number.isFinite(Date.parse((value as Data).fetchedAt));
const signal = () => new AbortController().signal;
const data = (age = 0): Data => ({ fetchedAt: new Date(NOW - age).toISOString(), facilities: [1, 2] });
const store = () => { const values = new Map<string, unknown>(); return { values, get: async (key: string) => values.get(key), put: async (key: string, value: unknown) => { values.set(key, value); } }; };
it("reuses a validated persistent dataset after reload without another download", async () => {
  const disk = store(); let downloads = 0;
  const load = async () => { downloads++; return data(); };
  await createMapDataCache(disk, () => NOW)("water-v1", signal(), valid, load);
  const reloaded = createMapDataCache(disk, () => NOW);
  assert.deepEqual(await reloaded("water-v1", signal(), valid, load), data());
  assert.equal(downloads, 1);
  await reloaded("food-v1", signal(), valid, load); assert.equal(downloads, 2);
});
it("shows bounded older data immediately, coalesces refreshes and delivers the new version", async () => {
  const disk = store(); disk.values.set("water", data(2 * DAY));
  const cache = createMapDataCache(disk, () => NOW); let resolve!: (v: Data) => void, calls = 0;
  const load = () => { calls++; return new Promise<Data>(r => { resolve = r; }); };
  let updated: Data | undefined;
  const old = await cache("water", signal(), valid, load, d => { updated = d; });
  assert.equal(old.stale, true); assert.equal(calls, 1);
  await cache("water", signal(), valid, load); assert.equal(calls, 1);
  resolve(data()); await new Promise(r => setImmediate(r));
  assert.deepEqual(updated, data()); assert.deepEqual(disk.values.get("water"), data());
});
it("rejects corrupt, future, expired and version-mismatched persisted records", async () => {
  for (const value of [{ fetchedAt: "broken" }, data(-DAY), data(8 * DAY)]) {
    const disk = store(); disk.values.set("v2", value); let calls = 0;
    await createMapDataCache(disk, () => NOW)("v2", signal(), valid, async () => { calls++; return data(); });
    assert.equal(calls, 1);
  }
});
it("does not poison the cache with failures and tolerates unavailable browser storage", async () => {
  const disk: MapCacheStore = { get: async () => { throw Error("disabled"); }, put: async () => { throw Error("quota"); } };
  const cache = createMapDataCache(disk, () => NOW);
  await assert.rejects(cache("a", signal(), valid, async () => { throw Error("offline"); }), /offline/);
  assert.deepEqual(await cache("a", signal(), valid, async () => data()), data());
  assert.deepEqual(await cache("a", signal(), valid, async () => { throw Error("must reuse memory"); }), data());
});
it("cancels one viewer without cancelling another viewer's shared dataset", async () => {
  const cache = createMapDataCache(store(), () => NOW), controller = new AbortController();
  let resolve!: (v: Data) => void, calls = 0;
  const load = () => { calls++; return new Promise<Data>(r => { resolve = r; }); };
  const first = cache("a", controller.signal, valid, load), second = cache("a", signal(), valid, load);
  await new Promise(r => setImmediate(r)); controller.abort();
  await assert.rejects(first, { name: "AbortError" });
  resolve(data()); assert.deepEqual(await second, data()); assert.equal(calls, 1);
});
it("official parking freshness can follow the publisher's half-hour interval without changing OSM reuse", async () => {
  const disk = store(); disk.values.set("official", data(31 * 60000)); disk.values.set("osm", data(31 * 60000));
  let calls = 0; const cache = createMapDataCache(disk, () => NOW), load = async () => { calls++; return data(); };
  const old = await cache("official", signal(), valid, load, undefined, 30 * 60000); assert.equal(old.stale, true);
  assert.equal((await cache("osm", signal(), valid, load)).stale, undefined); assert.equal(calls, 1);
});

it("bounds memory loaded from persistent hits, retaining the most recently used datasets", async () => {
  const disk = store(), reads = new Map<string, number>();
  for (let i = 0; i < 65; i++) disk.values.set(`dataset-${i}`, data());
  const cache = createMapDataCache({ ...disk, get: async key => {
    reads.set(key, (reads.get(key) ?? 0) + 1); return disk.values.get(key);
  } }, () => NOW);
  const mustNotDownload = async (): Promise<Data> => { throw Error("fresh persistent data is reusable"); };
  for (let i = 0; i < 65; i++) await cache(`dataset-${i}`, signal(), valid, mustNotDownload);
  await cache("dataset-64", signal(), valid, mustNotDownload); assert.equal(reads.get("dataset-64"), 1);
  await cache("dataset-0", signal(), valid, mustNotDownload); assert.equal(reads.get("dataset-0"), 2);
});

it("retires recognized old public versions and expired values without deleting future or unrelated schemas", () => {
  for (const key of ["amenities-v1:water-toilets", "parking-v3:osm", "facility-v1:sbb/8503000", "facility-v1:graubuenden/trin"])
    assert.equal(retirePublicMapRecord(key, data(), NOW), true, key);
  for (const key of ["amenities-v2:water-toilets", "parking-v4:official", "facility-v1:swisstlm3d"]) {
    assert.equal(retirePublicMapRecord(key, data(7 * DAY), NOW), false, key);
    for (const value of [data(7 * DAY + 1), data(-1), {}, null])
      assert.equal(retirePublicMapRecord(key, value, NOW), true, key);
  }
  for (const key of ["amenities-v3:new", "parking-v5:osm", "facility-v2:new", "reroute-journeys-v1", "unknown:source"])
    assert.equal(retirePublicMapRecord(key, data(20 * DAY), NOW), false, key);
});

it("automatically reaches expired later pages after a retained first page, yielding between bounded transactions", async () => {
  const initial = Object.getOwnPropertyDescriptor(globalThis, "indexedDB"), range = Object.getOwnPropertyDescriptor(globalThis, "IDBKeyRange");
  const values = new Map<string, unknown>();
  const fresh = { ...data(), fetchedAt: new Date().toISOString() };
  const retained = Array.from({ length: 64 }, (_, i) => `amenities-v2:retained-${String(i).padStart(2, "0")}`);
  for (const key of retained) values.set(key, fresh);
  for (let i = 0; i < 80; i++) values.set(`parking-v3:retired-${String(i).padStart(2, "0")}`, {});
  values.set("parking-v4:official", fresh);
  values.set("parking-v4:expired", { ...fresh, fetchedAt: new Date(Date.now() - 8 * DAY).toISOString() });
  values.set("parking-v5:future-release", {});
  values.set("reroute-journeys-v1", { personal: "untouched" });
  const examined: number[] = []; let yielded = false;
  let first!: Promise<void>, sharedDuringYield: Promise<void> | undefined;
  const db = { transaction(name: string, mode: string) {
    assert.equal(name, "datasets"); assert.equal(mode, "readwrite");
    if (examined.length) assert.equal(yielded, true, "Follow-up transactions must yield to other event-loop work");
    yielded = false;
    const batch = examined.push(0) - 1;
    const tx: any = { objectStore(storeName: string) {
      assert.equal(storeName, "datasets");
      return { openCursor(after?: { lower: string }) {
        const keys = [...values.keys()].sort().filter(key => !after || key > after.lower);
        const request: any = {}; let index = 0;
        const emit = () => {
          const key = keys[index++]; let continued = false;
          request.result = key === undefined ? null : { key, value: values.get(key), delete: () => values.delete(key),
            continue: () => { continued = true; queueMicrotask(emit); } };
          if (key !== undefined) examined[batch]++;
          request.onsuccess?.();
          if (!continued) queueMicrotask(() => {
            setTimeout(() => {
              yielded = true;
              if (batch === 0) sharedDuringYield = purgeRestrictedFacilityCache();
            }, 0);
            tx.oncomplete?.();
          });
        };
        queueMicrotask(emit); return request;
      } };
    } };
    return tx;
  } };
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: { open(name: string, version: number) {
    assert.equal(name, "bike-planner-public-map-v1"); assert.equal(version, 1);
    const request: any = { result: db }; queueMicrotask(() => request.onsuccess?.()); return request;
  } } });
  Object.defineProperty(globalThis, "IDBKeyRange", { configurable: true, value: { lowerBound: (lower: string, open: boolean) => {
    assert.equal(open, true); return { lower };
  } } });
  try {
    first = purgeRestrictedFacilityCache(); const shared = purgeRestrictedFacilityCache();
    assert.equal(first, shared); await first;
    assert.equal(first, sharedDuringYield, "Triggers during a yielded batch must coalesce with the active sweep");
    assert.deepEqual(examined, [64, 64, 20]);
    assert.deepEqual([...values.keys()].sort(), [...retained, "parking-v4:official", "parking-v5:future-release", "reroute-journeys-v1"]);
    assert.deepEqual(values.get("parking-v4:official"), fresh);
  } finally {
    if (initial) Object.defineProperty(globalThis, "indexedDB", initial); else Reflect.deleteProperty(globalThis, "indexedDB");
    if (range) Object.defineProperty(globalThis, "IDBKeyRange", range); else Reflect.deleteProperty(globalThis, "IDBKeyRange");
  }
});
