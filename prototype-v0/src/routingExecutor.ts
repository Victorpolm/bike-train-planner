import { solveRoutingRequest, type RoutingCalculation, type RoutingRequest } from "./routingRequest.ts";
import { RoutingRevisions } from "./routingRevision.ts";
import { searchTiming } from "./searchTiming.ts";
import { requestedObjectives } from "./journeyObjectives.ts";

export type SolverWorkerReply = { id: number; calculation?: RoutingCalculation; executionMs?: number; error?: { name: string; message: string } };
export type SolverWorkerPort = {
  postMessage(message: { id: number; request: RoutingRequest }): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<SolverWorkerReply>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
};
export type RoutingExecution = RoutingCalculation & { reused: boolean; execution: "worker" | "synchronous" | "cache";
  transferMs: number; executionMs: number; elapsedMs: number };
type Pending = { resolve: (reply: SolverWorkerReply) => void; reject: (error: unknown) => void; detach: () => void };
const browserWorker = (): SolverWorkerPort | undefined => typeof Worker === "undefined" ? undefined
  : new Worker(new URL("./routing.worker.ts", import.meta.url), { type: "module", name: "reroute-routing" });
class WorkerUnavailable extends Error {}

/** One executor per acquired graph. No persistent global journey cache. */
export class RoutingExecutor {
  private readonly revisions = new RoutingRevisions();
  private previous?: { key: string; calculation: RoutingCalculation };
  private worker?: SolverWorkerPort;
  private workerUnavailable = false;
  private pending = new Map<number, Pending>();
  private sequence = 0;
  private latest?: Promise<RoutingExecution>;
  private idle?: ReturnType<typeof setTimeout>;
  private readonly workerFactory: () => SolverWorkerPort | undefined;
  constructor(workerFactory: () => SolverWorkerPort | undefined = browserWorker) { this.workerFactory = workerFactory; }

  private getWorker(): SolverWorkerPort | undefined {
    if (this.workerUnavailable) return undefined;
    if (!this.worker) {
      try { this.worker = this.workerFactory(); }
      catch { this.workerUnavailable = true; return undefined; }
      if (!this.worker) { this.workerUnavailable = true; return undefined; }
      this.worker.onmessage = event => {
        const task = this.pending.get(event.data.id);
        if (!task) return; // A cancelled/terminated worker cannot publish a late reply.
        this.pending.delete(event.data.id); task.detach(); task.resolve(event.data);
        if (!this.pending.size) this.idle = setTimeout(() => this.releaseWorker(), 15_000);
      };
      this.worker.onerror = event => {
        event.preventDefault?.(); this.failWorker(new WorkerUnavailable(event.message || "Routing Worker unavailable"));
      };
      this.worker.onmessageerror = () => this.failWorker(new WorkerUnavailable("Routing Worker reply could not be decoded"));
    }
    return this.worker;
  }
  private releaseWorker() {
    if (this.idle) clearTimeout(this.idle);
    this.idle = undefined;
    const worker = this.worker; this.worker = undefined;
    if (worker) { worker.onmessage = null; worker.onerror = null; worker.onmessageerror = null; worker.terminate(); }
  }
  private failWorker(error: unknown) {
    this.workerUnavailable = true; this.releaseWorker();
    for (const task of this.pending.values()) { task.detach(); task.reject(error); }
    this.pending.clear();
  }
  /** Termination preempts a synchronous solver loop inside the Worker. */
  cancel(reason: unknown = new DOMException("Routing cancelled", "AbortError")) {
    this.sequence++; this.releaseWorker();
    for (const task of this.pending.values()) { task.detach(); task.reject(reason); }
    this.pending.clear(); this.latest = undefined;
  }

  /** Without Workers this remains synchronous, preserving the existing Node and
   * non-Worker API. Browser callers await the returned value. */
  run(request: RoutingRequest, signal: AbortSignal, reuse = true): RoutingExecution | Promise<RoutingExecution> {
    signal.throwIfAborted();
    const began = performance.now(), ticket = ++this.sequence;
    const timing = searchTiming(signal);
    // The measured synchronous single-goal solves are cheaper than even a
    // guarded scan of large captured geometry. Recompute there; browser Worker
    // requests retain mutation validation while in flight.
    const cacheEnabled = reuse && !(this.workerUnavailable && requestedObjectives(request.options).length === 1);
    const key = cacheEnabled ? timing ? timing.sync("reuse", () => this.revisions.key(request)) : this.revisions.key(request) : undefined;
    const cached = key === undefined ? undefined : this.previous?.key === key ? this.previous.calculation : undefined;
    if (cached) {
      const result: RoutingExecution = { ...cached, solverCalls: 0, reused: true, execution: "cache", transferMs: 0,
        executionMs: 0, elapsedMs: performance.now() - began };
      this.latest = Promise.resolve(result); return result;
    }
    const sync = (): RoutingExecution => {
      signal.throwIfAborted();
      const start = performance.now(), calculation = timing ? timing.sync("solving", () => solveRoutingRequest(request)) : solveRoutingRequest(request);
      timing?.solve(calculation.solverCalls);
      if (cacheEnabled && key !== undefined) this.previous = { key, calculation };
      else this.previous = undefined;
      return { ...calculation, reused: false, execution: "synchronous", transferMs: 0,
        executionMs: performance.now() - start, elapsedMs: performance.now() - began };
    };
    // Unsupported input shapes cannot safely cross structured clone; retain the
    // conservative direct path instead of invoking accessors during serialization.
    const worker = (cacheEnabled && key === undefined) ? undefined : this.getWorker();
    if (!worker) { const result = sync(); this.latest = Promise.resolve(result); return result; }
    const before = cacheEnabled ? key : this.revisions.key(request);
    if (before === undefined) { const result = sync(); this.latest = Promise.resolve(result); return result; }
    if (this.idle) clearTimeout(this.idle);
    this.idle = undefined;
    let transferMs = 0;
    const finishSolve = timing?.begin("solving");
    const pending = new Promise<SolverWorkerReply>((resolve, reject) => {
      const abort = () => this.cancel(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      this.pending.set(ticket, { resolve, reject, detach: () => signal.removeEventListener("abort", abort) });
      try {
        const transferStart = performance.now();
        worker.postMessage({ id: ticket, request });
        transferMs = performance.now() - transferStart;
      } catch (error) {
        this.pending.delete(ticket); signal.removeEventListener("abort", abort);
        this.failWorker(new WorkerUnavailable(error instanceof Error ? error.message : "Routing Worker unavailable"));
        reject(new WorkerUnavailable("Routing Worker could not accept this request"));
      }
    }).then(async reply => {
      finishSolve?.();
      if (reply.calculation) timing?.solve(reply.calculation.solverCalls);
      signal.throwIfAborted();
      // Earlier refreshes may await this result before making acquisition
      // decisions. Follow the newest already-requested refresh rather than
      // publishing a stale graph or returning before it is materialized.
      if (ticket !== this.sequence && this.latest) return this.latest;
      if (reply.error) { const error = new Error(reply.error.message); error.name = reply.error.name; throw error; }
      if (!reply.calculation) throw new Error("Routing Worker returned no calculation");
      // Shared route maps or formation freshness may change while solving. Re-run
      // the latest graph before any obsolete result is admitted to the interface.
      if (this.revisions.key(request) !== before) return this.run(request, signal, reuse);
      if (cacheEnabled) this.previous = { key: before, calculation: reply.calculation };
      else this.previous = undefined;
      return { ...reply.calculation, reused: false, execution: "worker" as const, transferMs,
        executionMs: reply.executionMs ?? 0, elapsedMs: performance.now() - began };
    }).catch(error => {
      finishSolve?.();
      signal.throwIfAborted();
      if (ticket !== this.sequence && this.latest) return this.latest;
      if (error instanceof WorkerUnavailable) return sync();
      throw error;
    });
    this.latest = pending;
    return pending;
  }
}
