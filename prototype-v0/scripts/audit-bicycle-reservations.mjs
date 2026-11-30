// Replays public test journeys, including exact dated national-index checks.
import { readFile } from 'node:fs/promises';
import { emptyNetwork } from '../src/model.ts';
import { addOjpConnections, OjpClient } from '../src/ojpClient.ts';
import { StationTransferClient } from '../src/stationTransferClient.ts';
import { handleStationTransfers } from '../server/stationTransferHandler.ts';
import { enrichHrdfReservation } from '../server/hrdfReservations.ts';
import { reservationCoverage, reservationGap } from '../src/reservationCoverage.ts';
const fixture=JSON.parse(await readFile(new URL('../src/fixtures/reservation-coverage-2026-11-02.json',import.meta.url),'utf8'));
const transferFetcher=(input,init)=>handleStationTransfers(new Request(new URL(String(input),'https://app.test'),init));
const results=[];
for(const sample of fixture.results) {
  const network=emptyNetwork();
  const legs=await Promise.all(sample.legs.map(async leg=>({...leg,rule:leg.rule&&leg.reference?await enrichHrdfReservation(leg.rule,leg.reference):leg.rule})));
  addOjpConnections(network,{legs,checked:sample.checked,warnings:sample.warnings??[]});
  await new StationTransferClient(transferFetcher).hydrate(network,new AbortController().signal);
  const client=new OjpClient(new AbortController().signal,async (_url,init)=>{
    const body=JSON.parse(init.body);
    const match=sample.details?.find(d=>d.journeyRef===body.journeyRef&&d.fromRef===body.fromRef&&d.toRef===body.toRef&&d.departure===body.departure&&d.arrival===body.arrival);
    if(!match?.detail)throw new Error('No captured detail response');
    return Response.json(match.detail);
  });
  await client.investigateBicycles(network,()=>true);
  const all=[...network.edges.values()].map(e=>e.leg);
  results.push({name:sample.name,...reservationCoverage(all),remaining:all.flatMap(leg=>{
    const gap=reservationGap(leg);return gap?[{operator:leg.operator,service:leg.service,from:leg.from,to:leg.to,reason:gap.code}]:[];
  })});
}
console.log(JSON.stringify({fixtureChecked:fixture.checked,comparison:'Captured Swiss OJP responses plus published policies and the HRDF reservation index; not a running OTP benchmark',results},null,2));
