import { solveRoutingRequest, type RoutingRequest } from "./routingRequest.ts";
import type { SolverWorkerReply } from "./routingExecutor.ts";

const worker = globalThis as unknown as {
  onmessage: ((event: MessageEvent<{ id: number; request: RoutingRequest }>) => void) | null;
  postMessage(reply: SolverWorkerReply): void;
};
worker.onmessage = event => {
  const { id, request } = event.data;
  try {
    const began = performance.now(), calculation = solveRoutingRequest(request);
    worker.postMessage({ id, calculation, executionMs: performance.now() - began });
  } catch (error) {
    worker.postMessage({ id, error: { name: error instanceof Error ? error.name : "Error",
      message: error instanceof Error ? error.message : "Routing calculation failed" } });
  }
};
