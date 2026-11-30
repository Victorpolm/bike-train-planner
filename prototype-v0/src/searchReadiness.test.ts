import assert from "node:assert/strict";
import { it } from "node:test";
import { plan } from "./api.ts";
import { DEFAULT_OPTIONS } from "./model.ts";
import { CyclingClient } from "./cyclingClient.ts";
import { cyclingKey, zeroCycling } from "./cycling.ts";
import { OjpClient } from "./ojpClient.ts";

it("publishes a checked journey before optional rail queries and retains it if those queries hit the deadline", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const start = new Date("2026-11-10T12:00:00Z"), signal = new AbortController().signal;
  const from = {label:"Origin",lat:30,lon:4}, to = {label:"Destination",lat:30,lon:4.2};
  const discovered = [{id:"discovery-a",name:"Origin stop",lat:30,lon:4.01}, {id:"discovery-b",name:"Destination stop",lat:30,lon:4.19}];
  // Timetable stops are a few metres away, as in the reported live response.
  const actual = [{id:"service-a",name:"Actual origin",lat:30,lon:4.0105}, {id:"service-b",name:"Actual destination",lat:30,lon:4.1895}];
  const shortcut = {id:"early-exit",name:"Distant early rail exit",lat:30,lon:4.1};
  let firstPublished = false, optionalReached!: () => void;
  const cycling = new CyclingClient(signal);
  cycling.route = async (a,b) => {
    if (a.id === shortcut.id && b === to) assert.ok(firstPublished,"Refine the nearby returned endpoint before a speculative long cycling finish");
    const route = {...zeroCycling(a,b),minutes:5,ridingSeconds:300,distanceKm:1};
    cycling.routes.set(cyclingKey(a,b),route); return route;
  };
  const optional = new Promise<void>(resolve => {optionalReached = resolve;});
  let calls=0;
  const ojp = new OjpClient(signal, async (_input,init) => {
    if (++calls === 1) return Response.json({checked:start.toISOString(),warnings:[],legs:[{
      mode:"transit",from:actual[0],to:actual[1],departure:"2026-11-10T12:20:00Z",arrival:"2026-11-10T12:40:00Z",
      category:"IR",service:"IR test",operator:"SOB",serviceName:null,direction:null,departurePlatform:null,arrivalPlatform:null,
    }, {mode:"transit",from:actual[0],to:shortcut,departure:"2026-11-10T12:20:00Z",arrival:"2026-11-10T12:25:00Z",
      category:"IR",service:"IR early",operator:"SOB",serviceName:null,direction:null,departurePlatform:null,arrivalPlatform:null,
    }]});
    optionalReached();
    assert.equal(firstPublished,true,"An optional timetable query must not run before endpoint refinement publishes the existing journey");
    return new Promise((_resolve,reject)=>init!.signal!.addEventListener("abort",()=>reject(init!.signal!.reason),{once:true}));
  });
  const pending=plan(from,to,"baseline",{...DEFAULT_OPTIONS,maxBikeMinutes:30,maxAccessMinutes:30,maxEgressMinutes:30,bicycleScope:"allow-uncertain"},signal,()=>{},s=>{
    if(s.baseline.journeys.some(j=>j.transitLegs.some(l=>l.mode==="transit")))firstPublished=true;
  },{start,gapMs:0,deadlineMs:1000,cyclingClient:cycling,cyclingFetcher:async()=>Response.json({}, {status:400}),ojpClient:ojp,
    fetcher:async input=>{const url=new URL(String(input));return Response.json({stations:[{...discovered[url.searchParams.get("y")==="4"?0:1],coordinate:{x:30,y:url.searchParams.get("y")==="4"?4.01:4.19},icon:"train"}]});}});
  await optional;
  t.mock.timers.tick(1001);
  const result=await pending;
  assert.equal(result.searchIncomplete,true);
  assert.ok(result.baseline.journeys.some(j=>j.transitLegs.some(l=>l.service==="IR test")));
  assert.ok(result.timing!.firstTransitMs !== null);
});
