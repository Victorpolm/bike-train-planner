import assert from "node:assert/strict";
import { it } from "node:test";
import captured from "./fixtures/reported-mountain-route-2026-11-10.json" with { type: "json" };
import { emptyNetwork, solve, type Options } from "./model.ts";
import { bicyclePermission } from "./bicyclePermission.ts";
import { cyclingEffort, type CyclingRoute } from "./cycling.ts";
import type { TransitLeg } from "./routing.ts";
import { explainEmptyResults } from "./emptyResults.ts";

it("explains the sampled mountain-route rejection without converting a bus ban or walking overrun into permission", () => {
  const network=emptyNetwork();
  network.cycling=new Map(captured.routes.map(r=>[r.key,r.route as unknown as CyclingRoute]));
  for(const [i,raw] of captured.legs.entries()) {
    const leg={...raw,departure:new Date(raw.departure),arrival:new Date(raw.arrival)} as unknown as TransitLeg;
    network.stops.set(leg.fromId!,{...leg.fromPoint!,id:leg.fromId!,name:leg.from!});
    network.stops.set(leg.toId!,{...leg.toPoint!,id:leg.toId!,name:leg.to!});
    network.edges.set(String(i),{id:String(i),from:leg.fromId!,to:leg.toId!,leg});
  }
  const options={...captured.options,bicycleScope:"allow-uncertain"} as Options;
  const run=(patch:Partial<Options>)=>solve(network,captured.origin,captured.destination,new Date(captured.start),{...options,...patch},"baseline");
  assert.equal(run({}).journeys.length,0);
  const reasons = explainEmptyResults({ network, origin: captured.origin, destination: captured.destination,
    start: new Date(captured.start), options, mode: "baseline", incomplete: true });
  assert.ok(reasons.some(r => r.code === "combined-limits"), JSON.stringify(reasons));
  assert.ok(reasons.some(r => r.code === "incomplete"));
  assert.ok(!reasons.some(r => r.code === "cycling-limit"), "Cannot attribute this empty result to cycling alone");
  const bus=[...network.edges.values()].filter(e=>e.leg.service==="B 401");
  assert.ok(bus.length>0);assert.ok(bus.every(e=>bicyclePermission(e.leg)==="prohibited"));
  const larger={maxBikeMinutes:90,maxAccessMinutes:90,maxEgressMinutes:90};
  assert.equal(run(larger).journeys.length,0,"More cycling alone does not remove a walking/pushing limit");
  const extendedAllowance=run({...larger,maxWalkingMinutes:60});
  assert.ok(extendedAllowance.journeys.length>0);
  assert.ok(extendedAllowance.journeys.every(j=>j.transitLegs.filter(l=>l.mode==="transit").every(l=>bicyclePermission(l)!=="prohibited")));
  assert.ok(extendedAllowance.journeys.some(j=>j.transitLegs.some(l=>l.service==="IR26")));
  const finish=captured.routes.find(r=>r.route?.from.id==="ch:1:sloid:5114")!.route as unknown as CyclingRoute;
  const effort=cyclingEffort(finish);
  assert.equal(finish.minutes,92);assert.ok(effort.bike>42&&effort.bike<44);assert.ok(effort.walk>49&&effort.walk<50);
});
