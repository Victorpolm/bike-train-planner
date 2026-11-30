import { handleStopIndex } from "./stopIndexHandler.ts";
import { injectCapabilities } from "./capabilities.ts";
import { handleStationTransfers } from "./stationTransferHandler.ts";
import { handleParking } from "./parkingHandler.ts";
import { handleAmenities, handleServices } from "./amenityHandler.ts";
import { handleFacilities } from "./facilityHandler.ts";
import { handleSwisstopo } from "./swisstopoHandler.ts";
import { handleTimetable, type TimetableEnvironment } from "./timetableHandler.ts";
import type { Plugin } from "vite";
import { handleOjp } from "./ojpHandler.ts";
import { handleFare } from "./fareHandler.ts";
import { handleOfficialCycling } from "./officialCyclingHandler.ts";

export function ojpDevelopment(key?: string, timetable: TimetableEnvironment = {}, fareKey?: string): Plugin {
  return { name: "server-only-ojp",
    transformIndexHtml(html) { return injectCapabilities(html, { OJP_API_KEY: key, ...timetable }); },
    configureServer(server) {
    server.middlewares.use(async (incoming, outgoing, next) => {
      const path = new URL(incoming.url ?? "/", "http://localhost").pathname;
      const stopIndex = path === "/api/stops/v1";
      const stationTransfers = path === "/api/station-transfers/v1";
      const parking = path === "/api/parking" || path.startsWith("/api/parking/v3/");
      const amenities = path === "/api/amenities/v1";
      const services = path.startsWith("/api/services/");
      const facilities = path.startsWith("/api/facilities/");
      if (path === "/api/official-cycling") {
        const chunks: Buffer[] = []; let size = 0;
        for await (const chunk of incoming) { size += chunk.length; if (size > 1024) { outgoing.writeHead(413); outgoing.end(); return; } chunks.push(Buffer.from(chunk)); }
        const response = await handleOfficialCycling(new Request("http://localhost/api/official-cycling", { method: incoming.method,
          body: incoming.method === "POST" ? Buffer.concat(chunks) : undefined }));
        outgoing.writeHead(response.status, Object.fromEntries(response.headers)); outgoing.end(await response.text()); return;
      }
      if (!incoming.url?.startsWith("/api/ojp/") && !incoming.url?.startsWith("/api/fares/") && !incoming.url?.startsWith("/api/timetable/") && !stopIndex && !stationTransfers && !parking && !amenities && !services && !facilities && incoming.url !== "/api/terrain") return next();
      try {
        const chunks: Buffer[] = []; let size = 0;
        for await (const chunk of incoming) {
          size += chunk.length;
          if (size > (incoming.url === "/api/terrain" ? 100000 : 8192)) { outgoing.writeHead(413); outgoing.end(); return; }
          chunks.push(Buffer.from(chunk));
        }
        const headers = new Headers();
        for (const [name, value] of Object.entries(incoming.headers)) if (value) headers.set(name, Array.isArray(value) ? value.join(",") : value);
        const request = new Request(`http://${incoming.headers.host}${incoming.url}`, {
          method: incoming.method, headers,
          body: ["GET", "HEAD"].includes(incoming.method ?? "GET") ? undefined : Buffer.concat(chunks),
        });
        const response = incoming.url === "/api/terrain" ? await handleSwisstopo(request)
          : stopIndex ? await handleStopIndex(request)
          : stationTransfers ? await handleStationTransfers(request)
          : amenities ? await handleAmenities(request)
          : facilities ? await handleFacilities(request)
          : services ? await handleServices(request)
          : parking ? await handleParking(request)
          : path.startsWith("/api/fares/") ? await handleFare(request, { OJP_API_KEY: key, OJP_FARE_API_KEY: fareKey })
          : path.startsWith("/api/timetable/") ? await handleTimetable(request, timetable) : await handleOjp(request, { OJP_API_KEY: key });
        outgoing.writeHead(response.status, Object.fromEntries(response.headers));
        outgoing.end(Buffer.from(await response.arrayBuffer()));
      } catch { outgoing.writeHead(500); outgoing.end("Service details unavailable"); }
    });
  } };
}
