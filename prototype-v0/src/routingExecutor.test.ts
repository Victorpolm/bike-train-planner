import assert from "node:assert/strict";
import { it } from "node:test";
import { Worker as NodeWorker } from "node:worker_threads";
import { RoutingExecutor, type SolverWorkerPort, type SolverWorkerReply } from "./routingExecutor.ts";
import { solveRoutingRequest, type RoutingRequest } from "./routingRequest.ts";
import { DEFAULT_OPTIONS, emptyNetwork } from "./model.ts";
import type { TransitLeg } from "./routing.ts";

function fixture(): RoutingRequest {
  const start = new Date("2026-11-28T10:00:00Z"), network = emptyNetwork();
  const origin = { label: "A", stopId: "a", lat: 47, lon: 8 }, destination = { label: "B", stopId: "b", lat: 47.1, lon: 8.1 };
  for (const p of [origin, destination]) network.stops.set(p.stopId, { id: p.stopId, name: p.label, lat: p.lat, lon: p.lon });
  for (const [id, minutes, permission] of [["unknown-fast", 10, "unknown"], ["allowed-slower", 15, "allowed"]] as const) {
    const leg: TransitLeg = { mode: "transit", service: id, serviceName: id, from: "A", to: "B", fromId: "a", toId: "b",
      fromPoint: origin, toPoint: destination, departure: new Date(+start+5*60_000), arrival: new Date(+start+minutes*60_000),
      direction: null, departurePlatform: null, arrivalPlatform: null,
      bicycleEvidence: { permission, source: { title: "test", url: "https://example.invalid", checked: start.toISOString() },
        fromId: "a", toId: "b", departure: new Date(+start+5*60_000).toISOString(), service: id } };
    network.edges.set(id, { id, from: "a", to: "b", leg });
  }
  return { network, origin, destination, start, options: { ...DEFAULT_OPTIONS, objectives: ["fastest"],
    maxAccessMinutes: 0, maxEgressMinutes: 0, maxBikeMinutes: 0, maxIntermediateMinutes: 0 }, extended: true };
}

class FakeWorker implements SolverWorkerPort {
  onmessage: SolverWorkerPort["onmessage"] = null;
  onerror: SolverWorkerPort["onerror"] = null;
  onmessageerror: SolverWorkerPort["onmessageerror"] = null;
  messages: { id: number; request: RoutingRequest }[] = [];
  terminated = false;
  postMessage(message: { id: number; request: RoutingRequest }) { this.messages.push(structuredClone(message)); }
  terminate() { this.terminated = true; }
  complete(index: number) {
    const message = this.messages[index];
    this.onmessage?.({ data: { id: message.id, calculation: solveRoutingRequest(message.request), executionMs: 1 } } as MessageEvent<SolverWorkerReply>);
  }
}

it("synchronous fallback preserves independent permission scopes, all models and mutation invalidation", () => {
  const request = fixture(), executor = new RoutingExecutor(() => undefined), signal = new AbortController().signal;
  request.options.objectives = ["fastest", "less-effort"];
  const first = executor.run(request, signal); assert.ok(!(first instanceof Promise));
  assert.deepEqual(first.results, solveRoutingRequest(request).results);
  assert.ok(first.results.possible.baseline.journeys.some(j => j.services.includes("unknown-fast")));
  assert.ok(first.results.confirmed.baseline.journeys.every(j => !j.services.includes("unknown-fast")));
  const cached = executor.run(request, signal); assert.ok(!(cached instanceof Promise)); assert.equal(cached.reused, true);
  request.network.edges.get("allowed-slower")!.leg.bicycleEvidence!.permission = "prohibited";
  const changed = executor.run(request, signal); assert.ok(!(changed instanceof Promise)); assert.equal(changed.reused, false);
  assert.equal(changed.results.confirmed.baseline.journeys.length, 0);
});

it("single-goal synchronous refreshes bypass the guard after Worker unavailability is known", () => {
  const request = fixture(), executor = new RoutingExecutor(() => undefined), signal = new AbortController().signal;
  executor.run(request,signal);
  const next = executor.run(request,signal); assert.ok(!(next instanceof Promise)); assert.equal(next.reused,false);
  request.network.edges.get("allowed-slower")!.leg.bicycleEvidence!.permission="prohibited";
  const changed=executor.run(request,signal); assert.ok(!(changed instanceof Promise));
  assert.equal(changed.results.confirmed.baseline.journeys.length,0);
});

it("Worker transport preserves Date/Map inputs and exact scoped results", async () => {
  const worker = new FakeWorker(), executor = new RoutingExecutor(() => worker), request = fixture();
  const pending = executor.run(request, new AbortController().signal);
  assert.ok(pending instanceof Promise);
  assert.ok(worker.messages[0].request.network.edges instanceof Map);
  assert.ok(worker.messages[0].request.start instanceof Date);
  worker.complete(0);
  const result = await pending; assert.equal(result.execution, "worker");
  assert.deepEqual(result.results, solveRoutingRequest(request).results);
  executor.cancel();
});

it("abort terminates a blocked Worker and ignores its late reply", async () => {
  const worker = new FakeWorker(), executor = new RoutingExecutor(() => worker), controller = new AbortController();
  const pending = executor.run(fixture(), controller.signal); const reply = worker.onmessage;
  controller.abort(); await assert.rejects(pending, { name: "AbortError" });
  assert.equal(worker.terminated, true); assert.equal(worker.onmessage, null);
  reply?.({ data: { id: worker.messages[0].id, calculation: solveRoutingRequest(worker.messages[0].request) } } as MessageEvent<SolverWorkerReply>);
});

it("in-flight nested mutations trigger a new solve before any stale answer is returned", async () => {
  const worker = new FakeWorker(), executor = new RoutingExecutor(() => worker), request = fixture();
  const pending = executor.run(request, new AbortController().signal);
  request.network.edges.get("allowed-slower")!.leg.bicycleEvidence!.permission = "prohibited";
  worker.complete(0); await Promise.resolve(); await Promise.resolve();
  assert.equal(worker.messages.length, 2);
  worker.complete(1); const result = await pending;
  assert.equal(result.results.confirmed.baseline.journeys.length, 0);
  executor.cancel();
});

it("an older refresh follows the latest requested graph without publishing an obsolete answer", async () => {
  const worker = new FakeWorker(), executor = new RoutingExecutor(() => worker), request = fixture(), signal = new AbortController().signal;
  const first = executor.run(request, signal);
  request.network.edges.get("allowed-slower")!.leg.bicycleEvidence!.permission = "prohibited";
  const second = executor.run(request, signal);
  worker.complete(0); worker.complete(1);
  const [a,b] = await Promise.all([first,second]); assert.deepEqual(a.results,b.results);
  assert.equal(a.results.confirmed.baseline.journeys.length,0); executor.cancel();
});

it("worker startup failure falls back without changing results", async () => {
  const request = fixture(), executor = new RoutingExecutor(() => { throw new Error("Workers unavailable"); });
  const result = await executor.run(request,new AbortController().signal);
  assert.equal(result.execution,"synchronous"); assert.deepEqual(result.results,solveRoutingRequest(request).results);
});

it("real isolated thread returns equivalent scoped and waypoint-frontier calculations", async () => {
  const module = new URL("./routingRequest.ts", import.meta.url).href;
  const node = new NodeWorker(`const { parentPort } = require('node:worker_threads');
    import(${JSON.stringify(module)}).then(({solveRoutingRequest}) => parentPort.on('message', ({id,request}) => {
      try { parentPort.postMessage({id,calculation:solveRoutingRequest(request)}); }
      catch(error) { parentPort.postMessage({id,error:{name:error.name,message:error.message}}); }
    }));`, { eval: true });
  const bridge: SolverWorkerPort = { onmessage: null, onerror: null, onmessageerror: null,
    postMessage: message => node.postMessage(message), terminate: () => { void node.terminate(); } };
  node.on("message", data => bridge.onmessage?.({data} as MessageEvent<SolverWorkerReply>));
  node.on("error", error => bridge.onerror?.({message:error.message,preventDefault(){}} as ErrorEvent));
  const executor = new RoutingExecutor(() => bridge);
  try {
    for (const analysis of [undefined,{mode:"baseline" as const,forceWaypoints:true},{mode:"extended" as const,forceWaypoints:true}]) {
      const request = {...fixture(),analysis};
      const actual = await executor.run(request,new AbortController().signal);
      assert.deepEqual(actual.results,solveRoutingRequest(request).results);
      assert.equal(actual.execution,"worker");
    }
  } finally { executor.cancel(); }
});
