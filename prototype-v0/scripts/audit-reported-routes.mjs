// Diagnostic: credentials stay in stdin/memory and are sent only to this Site.
import { createInterface } from 'node:readline';
import { writeFile } from 'node:fs/promises';
import { plan, searchWarnings } from '../src/api.ts';
import { preferenceOptions } from '../src/preferences.ts';
import { carriageForLeg } from '../src/bicycleCarriage.ts';
import { operatorCode } from '../src/normalization.ts';
import { operatorBicycleRule } from '../src/operatorBicycleRules.ts';
import { explainEmptyResults } from '../src/emptyResults.ts';
const reader=createInterface({input:process.stdin,terminal:false});
console.log('Ready for private Site probe token on stdin (input hidden).');
let token; for await (const line of reader) {token=JSON.parse(line).token;break;} reader.close();
const base='https://bike-train-prototype-victorpolm.tim-gehrunge-2308.chatgpt.site';
const nativeFetch=globalThis.fetch;
const requests=[];
globalThis.fetch=async(input,init={})=>{
 const original=String(input),url=new URL(original,base),headers=new Headers(init.headers);
 if(url.origin===base) headers.set('OAI-Sites-Authorization','Bearer '+token.replace(/^Bearer\s+/i,''));
 const entry={url:url.href,body:init.body,started:new Date().toISOString()};requests.push(entry);
 try {const r=await nativeFetch(url,{...init,headers});entry.status=r.status;
   const text=await r.text();try{entry.response=JSON.parse(text);}catch{entry.response=text.slice(0,200);}
   console.log(JSON.stringify({url:url.pathname,status:r.status,ms:Date.now()-Date.parse(entry.started)}));
   return new Response(text,{status:r.status,headers:r.headers});
 }catch(e){entry.error=e.message;console.log(JSON.stringify({url:url.href,error:e.message,cause:e.cause?.message}));throw e;}
};
const points=[[[47.27780,9.14002],[46.76344,8.64495]],[[47.05840,8.30752],[47.23959,8.82681]]];
const results=[];
for(const [index,pair] of points.entries()) {
 if(process.argv[5] && Number(process.argv[5])!==index+1) continue;
 const places=pair.map(([lat,lon])=>({lat,lon,label:`Map point · ${lat.toFixed(5)}, ${lon.toFixed(5)}`}));
 let last;
 try {const session=await plan(...places,'baseline',preferenceOptions(process.argv[4]??'commuter','none'),new AbortController().signal,
   message=>console.log(JSON.stringify({route:index+1,message})),s=>{last=s;},
   {start:new Date(process.argv[3]??'2026-11-10T12:00:00Z')});
   last=session;
 }catch(e){console.log(JSON.stringify({route:index+1,error:e.message}));}
 if(last) results.push({route:index+1,origin:last.origin,destination:last.destination,options:last.options,start:last.start,
   origins:last.originStations,destinations:last.destinationStations,timing:last.timing,warnings:searchWarnings(last),
   cyclingLinks:[...last.network.cycling??[]].map(([key,route])=>({key,route})),
   journeys:last.baseline.journeys,allTransit:last.allTransit?.baseline.journeys,confirmed:last.confirmed?.baseline.journeys,
   emptyReasons:last.baseline.journeys.length ? [] : explainEmptyResults({...last,mode:'baseline',incomplete:last.searchIncomplete,
     failures:[...last.cyclingClient?.failureKinds??[]],passengerJourneys:last.allTransit?.baseline.journeys}),
   edges:[...last.network.edges.values()].map(({leg})=>({leg,result:carriageForLeg(leg),operator:operatorCode(leg.operator),operatorRule:operatorBicycleRule(leg)}))});
 await writeFile(process.argv[2],JSON.stringify({checked:new Date().toISOString(),results,requests},null,2)+'\n');
 console.log(JSON.stringify({route:index+1,journeys:last?.baseline.journeys.length,edges:last?.network.edges.size,
   reservations:results.at(-1)?.edges.map(e=>({service:e.leg.service,operator:e.operator,reservation:e.result.bikeReservation,requirements:e.leg.bicycleEvidence?.prerequisites}))}));
}
