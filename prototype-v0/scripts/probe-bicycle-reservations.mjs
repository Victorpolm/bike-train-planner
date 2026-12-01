// Explicit diagnostic only. A private-Site probe token is read from stdin;
// never stored, logged or sent anywhere except the named Re.route Site.
import { createInterface } from 'node:readline';
import { readFile, writeFile } from 'node:fs/promises';
import { enrichHrdfReservation } from '../server/hrdfReservations.ts';
import { emptyNetwork } from '../src/model.ts';
import { addOjpConnections } from '../src/ojpClient.ts';
import { StationTransferClient } from '../src/stationTransferClient.ts';
import { handleStationTransfers } from '../server/stationTransferHandler.ts';
import { carriageForLeg } from '../src/bicycleCarriage.ts';
import { reservationCoverage } from '../src/reservationCoverage.ts';

console.log('Ready for private Site probe token on stdin (do not echo input).');
const reader = createInterface({ input: process.stdin, terminal: false });
let token;
for await (const line of reader) { token = JSON.parse(line).token; break; }
reader.close();
if (typeof token !== 'string' || !token) throw new Error('Missing private Site probe token');
const base = 'https://bike-train-prototype-victorpolm.tim-gehrunge-2308.chatgpt.site';
const stop = (id, name, lat, lon) => ({ id, name, lat, lon });
const queries = [
  {name:'STI31 Thun–Heiligenschwendi',from:stop('8507180','Thun, Bahnhof',46.7549,7.6296),to:stop('8576542','Heiligenschwendi, Reha Zentrum',46.7514,7.6992),departure:'2026-11-03T05:00:00Z'},
  {name:'Zentralbahn Luzern–Stans',from:stop('8505000','Luzern',47.0502,8.3102),to:stop('8508391','Stans',46.9595,8.3658),departure:'2026-11-03T07:00:00Z'},
  {name:'RhB Chur–Davos Platz',from:stop('8509000','Chur',46.8532,9.5294),to:stop('8509080','Davos Platz',46.7915,9.8203),departure:'2026-11-03T07:00:00Z'},
];
const transferFetcher = (input, init) => handleStationTransfers(new Request(new URL(String(input), 'https://app.test'), init));
const detailsOnly = process.argv[2] === '--details-only';
const results = detailsOnly ? JSON.parse(await readFile(process.argv[3], 'utf8')).results : [];
for (const {name, ...query} of detailsOnly ? [] : queries) {
  const response = await fetch(base + '/api/ojp/connections', { method:'POST', signal:AbortSignal.timeout(40000),
    headers:{'Content-Type':'application/json','OAI-Sites-Authorization':'Bearer '+token.replace(/^Bearer\s+/i,'')},body:JSON.stringify(query) });
  if(!response.ok) { results.push({name,status:response.status}); console.log(JSON.stringify(results.at(-1))); continue; }
  const data = await response.json();
  if (!Array.isArray(data.legs)) {results.push({name,status:'unexpected-response'});continue;}
  const before=emptyNetwork(); addOjpConnections(before,data);
  await new StationTransferClient(transferFetcher).hydrate(before,new AbortController().signal);
  const observed=[];
  for(const edge of before.edges.values()) {
    const original=carriageForLeg(edge.leg); const input=data.legs.find(l=>l.reference?.journeyRef===edge.leg.ojp?.journeyRef && l.departure===edge.leg.departure?.toISOString());
    if(!input?.reference || !input.rule)continue;
    const rule=await enrichHrdfReservation(input.rule,input.reference);
    observed.push({service:input.service,operator:input.operator,from:input.from.name,to:input.to.name,departure:input.departure,
      apiReservation:input.rule.bikeReservation,previousAppReservation:original.bikeReservation,index:rule.reservationTimetable,afterApiReservation:rule.bikeReservation});
  }
  results.push({name,checked:data.checked,warnings:data.warnings,before:reservationCoverage([...before.edges.values()].map(e=>e.leg)),observed,
    legs:data.legs.map(({from,to,departure,arrival,mode,service,serviceName,category,operator,direction,departurePlatform,arrivalPlatform,reference,rule})=>
      ({from,to,departure,arrival,mode,service,serviceName,category,operator,direction,departurePlatform,arrivalPlatform,reference,rule}))});
  console.log(JSON.stringify({name,status:response.status,services:observed.length,matched:observed.filter(x=>x.index?.status==='matched').length,
    before:results.at(-1).before,observed}));
}
if (detailsOnly) for (const entry of results) {
  entry.details = [];
  for (const leg of (entry.legs ?? []).filter(l => l.operator === 'ojp:72').slice(0, 2)) {
    const { journeyRef, operatingDay, fromRef, toRef, departure, arrival } = leg.reference;
    const response = await fetch(base + '/api/ojp/tripinfo', { method:'POST', signal:AbortSignal.timeout(40000),
      headers:{'Content-Type':'application/json','OAI-Sites-Authorization':'Bearer '+token.replace(/^Bearer\s+/i,'')},
      body:JSON.stringify({journeyRef, operatingDay, fromRef, toRef, departure, arrival}) });
    if(!response.ok) { entry.details.push({journeyRef,status:response.status}); continue; }
    const detail = await response.json();
    entry.details.push({journeyRef, fromRef, toRef, departure, arrival, detail});
    console.log(JSON.stringify({service:leg.service,from:leg.from.name,to:leg.to.name,rule:detail.rule}));
  }
}
const output = process.argv[detailsOnly ? 3 : 2];
if (output) await writeFile(output,JSON.stringify({checked:new Date().toISOString(),results},null,2)+'\n');
