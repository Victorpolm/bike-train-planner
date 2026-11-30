import { handleStopIndex } from "./stopIndexHandler.ts";
import { createOfficialStopLoader } from "./officialStopRefresh.ts";
const officialStops = createOfficialStopLoader();
import { injectCapabilities } from "./capabilities.ts";
import { handleMaintenance } from "./maintenanceHandler.ts";
import { createTransferFeedLoader } from "./transferFeeds.ts";
const transferFeed = createTransferFeedLoader();
import { handleStationTransfers } from "./stationTransferHandler.ts";
import { handleParking } from "./parkingHandler.ts";
import { handleAmenities, handleServices } from "./amenityHandler.ts";
import { handleFacilities } from "./facilityHandler.ts";
import { handleSwisstopo } from "./swisstopoHandler.ts";
import assets from "virtual:bike-assets";
import { handleTimetable, type TimetableEnvironment } from "./timetableHandler.ts";
import { handleOjp, type OjpEnvironment } from "./ojpHandler.ts";
import { handleFare, type FareEnvironment } from "./fareHandler.ts";
import { handleOfficialCycling } from "./officialCyclingHandler.ts";

export default {
  async fetch(request: Request, env: OjpEnvironment & TimetableEnvironment & FareEnvironment, context?: { waitUntil(task: Promise<unknown>): void }): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path.startsWith("/api/maintenance/")) return handleMaintenance(request, env);
    if (path === "/api/stops/v1") {
      const response = await handleStopIndex(request,
        () => officialStops.load(request, context ? task => context.waitUntil(task) : undefined));
      const status = officialStops.status();
      response.headers.set("X-Stop-Refresh-Capable", String(status.capable));
      response.headers.set("X-Stop-Refresh-State", status.state);
      response.headers.set("X-Stop-Snapshot-Origin", status.snapshotOrigin);
      if (status.metadataCheckedAt) response.headers.set("X-Stop-Metadata-Checked", status.metadataCheckedAt);
      return response;
    }
    if (path === "/api/official-cycling") return handleOfficialCycling(request);
    if (path === "/api/station-transfers/v1") return handleStationTransfers(request, day => transferFeed(day, context ? task => context.waitUntil(task) : undefined));
    if (path === "/api/amenities/v1") return handleAmenities(request, fetch, context ? task => context.waitUntil(task) : undefined);
    if (path.startsWith("/api/facilities/")) return handleFacilities(request);
    if (path.startsWith("/api/services/")) return handleServices(request, fetch, context ? task => context.waitUntil(task) : undefined);
    if (path === "/api/parking" || path.startsWith("/api/parking/v3/")) return handleParking(request);
    if (path === "/api/terrain") return handleSwisstopo(request);
    if (path.startsWith("/api/timetable/")) return handleTimetable(request, env);
    if (path.startsWith("/api/ojp/")) return handleOjp(request, env, day => {
      const work = transferFeed(day, context ? task => context.waitUntil(task) : undefined);
      // Optional inline enrichment may stop waiting before a successor edition
      // loads; retain that shared bounded load for the normal hydration fallback.
      context?.waitUntil(work.catch(() => {}));
      return work;
    });
    if (path.startsWith("/api/fares/")) return handleFare(request, env);
    if (!["GET", "HEAD"].includes(request.method)) return new Response("Method not allowed", { status: 405 });
    const asset = assets[path === "/" ? "/index.html" : path];
    if (!asset) return new Response("Not found", { status: 404 });
    if (request.method === "GET" && ["/", "/index.html"].includes(path))
      officialStops.warm(request, context ? task => context.waitUntil(task) : undefined);
    const bytes = Uint8Array.from(atob(asset.data), c => c.charCodeAt(0));
    const body = asset.type.startsWith("text/html") ? injectCapabilities(new TextDecoder().decode(bytes), env) : bytes;
    return new Response(request.method === "HEAD" ? null : body, { headers: {
      "Content-Type": asset.type, "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "Cache-Control": path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
    } });
  },
};
