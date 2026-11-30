// Node 24: render the actual React panels without a browser or network access.
// This verifies content and escaping, not interactive/visual phone acceptance.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('.') && context.parentURL) {
      const base = new URL(specifier, context.parentURL);
      for (const ext of ['.ts', '.tsx']) {
        const url = new URL(base.href + ext);
        if (existsSync(url)) return { url: url.href, shortCircuit: true };
      }
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
    if (/\.tsx?$/.test(url)) return { format: 'module', shortCircuit: true,
      source: ts.transpileModule(readFileSync(new URL(url), 'utf8'), { fileName: fileURLToPath(url),
        compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText };
    return next(url, context);
  },
});


const { default: Quality } = await import('../src/JourneyDataQuality.tsx');
const { default: FareDetails } = await import('../src/FareDetails.tsx');
const { DEFAULT_FARE_PROFILE } = await import('../src/fares.ts');
const render = (component, props) => renderToStaticMarkup(h(component, props));
const train = {mode:'transit', from:'Zürich HB', to:'Baden', fromId:'8503000',toId:'8503504',
  departure:new Date('2026-10-11T08:00:00Z'),arrival:new Date('2026-10-11T08:30:00Z'),operator:'SBB',category:'IR',service:'IR35'};
let panels=0;
for (const takeBikeOnTransit of [true,false]) {
  const journey={transitLegs:[{...train,operator:'Unknown',service:'<script>service</script>'}]};
  const html=render(Quality,{journey,profile:DEFAULT_FARE_PROFILE,takeBikeOnTransit});panels++;
  assert.match(html,/Download journey report/);assert.match(html,/Nothing is sent automatically/);
  assert.match(html,/Observed cycling minutes/);assert.match(html,/Service-specific GTFS exceptions/);
  if(takeBikeOnTransit) {assert.match(html,/&lt;script&gt;service/);assert.doesNotMatch(html,/<script>/);}
  else assert.doesNotMatch(html,/Bicycle permission needs checking/);
}
for(const passenger of ['full','half-fare','ga']) {
  const html=render(FareDetails,{journey:{transitLegs:[train]},profile:{...DEFAULT_FARE_PROFILE,passenger}});panels++;
  assert.match(html,/Published tariff/);assert.match(html,/Published standard fare/);
  assert.match(html,/Data quality and corrections/);assert.doesNotMatch(html,/Estimated additional cost/);
}
const {default: PriceValue}=await import('../src/ui/PriceValue.tsx');
const {knownPrice,unknownPrice}=await import('../src/priced.ts');
const source={title:'Official tariff',url:'https://example.test',checked:'2026-10-11'};
const restricted=render(PriceValue,{price:knownPrice(12,'Sparbillett',source,{flexibility:'train-bound',environment:'test'})});panels++;
assert.match(restricted,/Only on the quoted train/);assert.match(restricted,/limited availability/);assert.match(restricted,/test fare estimate/);
assert.match(restricted,/Official tariff/);assert.match(restricted,/Quote checked|Source reviewed/);
const timedOffer=render(PriceValue,{price:knownPrice(8,'Time ticket',source,{flexibility:'time-bound',availability:'capacity-limited',basis:'quoted',checkedAt:'2026-10-13T08:30:00Z'})});panels++;
assert.match(timedOffer,/Only within the quoted time window/);assert.match(timedOffer,/limited availability/);assert.match(timedOffer,/Quote checked/);
const denied=render(PriceValue,{price:unknownPrice('Carriage prohibited','prohibited')});panels++;
assert.doesNotMatch(denied,/CHF/);assert.match(denied,/Not permitted/);
const {default:TimeSummary}=await import('../src/ui/JourneyTimeSummary.tsx');
const broken=render(TimeSummary,{timing:{journey:{realtimeStatus:{state:'broken'}}},requestedStart:new Date()});panels++;
assert.match(broken,/Connection no longer feasible/);assert.doesNotMatch(broken,/Arrive <b>|Leave <b>|[0-9]{2}:[0-9]{2}/);
const {default:TransitTime}=await import('../src/ui/TransitTime.tsx');
const early=render(TransitTime,{timing:{at:new Date('2026-10-11T08:16:00Z'),scheduled:new Date('2026-10-11T08:20:00Z'),basis:'estimated',freshness:'stale',delayMinutes:-4,cancelled:false,undefinedDelay:false}});panels++;
assert.match(early,/4 min early/);assert.match(early,/out of date/);assert.match(early,/Scheduled/);
const {departureTiming}=await import('../src/realtime.ts');
const cancelled=render(TransitTime,{timing:departureTiming({...train,realtime:{checkedAt:'2026-10-11T08:00:00Z',estimatedDeparture:'2026-10-11T08:15:00Z',cancelled:true}},Date.parse('2026-10-11T08:01:00Z'))});panels++;
assert.match(cancelled,/Cancelled · original time/);assert.match(cancelled,/10:00/);assert.doesNotMatch(cancelled,/10:15|fresh estimate/);
const failed=render(TransitTime,{timing:{at:new Date('2026-10-11T08:16:00Z'),scheduled:new Date('2026-10-11T08:20:00Z'),basis:'estimated',freshness:'stale',delayMinutes:-4,cancelled:false,undefinedDelay:false,refreshFailed:true}});panels++;
assert.match(failed,/last live check failed/);assert.doesNotMatch(failed,/fresh estimate/);
const indefinite=render(TimeSummary,{timing:{journey:{realtimeStatus:{state:'at-risk'},transitLegs:[{mode:'transit',realtime:{undefinedDelay:true}}]}},requestedStart:new Date()});panels++;
assert.match(indefinite,/Arrival time unknown/);assert.doesNotMatch(indefinite,/Arrive <b>|[0-9]{2}:[0-9]{2}/);
const local={...train,from:'Genève, Plainpalais',to:'Genève, Rive',fromId:'8587907',toId:'8587061',operator:'TPG',category:'T',service:'12'};
const geneva=render(FareDetails,{journey:{transitLegs:[local]},profile:DEFAULT_FARE_PROFILE});panels++;
assert.match(geneva,/CHF 5.00/);assert.match(geneva,/Local operator tickets and conditions/);
assert.match(geneva,/independent Re.route extraction/);assert.match(geneva,/60 minutes/);assert.match(geneva,/short-hop/);
const {default:TariffHealth}=await import('../src/ui/TariffHealth.tsx');
const renewal=render(TariffHealth,{});panels++;
assert.match(renewal,/TPG Zone 10 line 12/);assert.match(renewal,/BERNMOBIL/);assert.match(renewal,/not a publisher/);
assert.match(renewal,/API-key expiry/);assert.match(renewal,/does not imply that recurring checks are enabled/);
const { default: BicycleDetails } = await import('../src/BicycleCarriageDetails.tsx');
const { withTripInfoRule, interpretBicycleAttributes } = await import('../src/bicycleCarriage.ts');
for (const [code, expected] of [['A__VR','Bikes allowed · Reservation required'], ['A__VN','Bikes not allowed on this section'], ['A__VH','Bikes allowed · No reservation required']]) {
  const evidence = withTripInfoRule({permission:'unknown',fromId:train.fromId,toId:train.toId,departure:train.departure.toISOString(),service:train.service,operator:train.operator,
    source:{title:'Provider',url:'https://example.test',checked:'2026-11-01'},conditions:[]},interpretBicycleAttributes([{code,text:'',scope:'service'}]),'2026-11-01');
  const html = render(BicycleDetails,{leg:{...train,bicycleEvidence:evidence},profile:DEFAULT_FARE_PROFILE}); panels++;
  assert.ok(html.includes(expected)); assert.match(html,/<svg/); assert.doesNotMatch(html,/Unknown — check with the operator/);
}
const missing=render(BicycleDetails,{leg:{...train,operator:'Unmapped'},profile:DEFAULT_FARE_PROFILE});panels++;
assert.match(missing,/Bicycle information missing for this service/);assert.match(missing,/If bicycle carriage is permitted: no reservation required/);
const checkedTime={at:new Date('2026-11-01T10:00:00Z'),scheduled:new Date('2026-11-01T10:00:00Z'),basis:'estimated',freshness:'fresh',delayMinutes:0,delaySeconds:0,cancelled:false,undefinedDelay:false};
const ontime=render(TransitTime,{timing:checkedTime});panels++; assert.match(ontime,/On time/);assert.doesNotMatch(ontime,/\+0 min/);
for(const timing of [{...checkedTime,basis:'scheduled'},{...checkedTime,freshness:'stale'},{...checkedTime,delaySeconds:20}]) {
  const html=render(TransitTime,{timing});panels++;assert.doesNotMatch(html,/On time/);
}
for (const [status, text] of [['matched','A bicycle-equipped coach runs through your section.'],['no-data','No usable bicycle coach is confirmed for the whole section.'],['auth-failed','The formation API rejected its configured key.']]) {
  const formation={status,message:text,checked:new Date().toISOString(),source:'https://opentransportdata.swiss/en/cookbook/realtime-prediction-cookbook/formationsdaten/',
    ...(status==='matched'?{coaches:['2'],rule:interpretBicycleAttributes([{code:'A__VR',text:'Bicycle reservation required',scope:'segment'}])}:{})};
  const evidence={permission:'unknown',fromId:train.fromId,toId:train.toId,departure:train.departure.toISOString(),service:train.service,operator:train.operator,
    source:{title:'OJP',url:'https://example.test',checked:'2026-11-01'},conditions:[],formation};
  const html=render(BicycleDetails,{leg:{...train,bicycleEvidence:evidence},profile:DEFAULT_FARE_PROFILE});panels++;
  assert.ok(html.includes(text));assert.match(html,/Train formation evidence/);
  if(status==='matched') { assert.match(html,/Reservation required/);assert.match(html,/Bicycle coach: 2/); }
}
console.log(JSON.stringify({panels,status:'passed',browserInteraction:'not-tested'}));

// Production-captured B31 has no bike symbol; show sourced rule inference.
const b31Fixture=JSON.parse(readFileSync(new URL('../src/fixtures/bicycle-2026-11-02.json',import.meta.url),'utf8')).b31;
const {emptyNetwork}=await import('../src/model.ts');
const {addOjpConnections}=await import('../src/ojpClient.ts');
const b31Network=emptyNetwork();
for(const s of [b31Fixture.query.from,b31Fixture.query.to]) b31Network.stops.set(s.id,s);
addOjpConnections(b31Network,{legs:[b31Fixture.leg],checked:b31Fixture.checked,warnings:[]});
const b31Leg=[...b31Network.edges.values()][0].leg;
const b31Html=render(BicycleDetails,{leg:b31Leg,profile:DEFAULT_FARE_PROFILE});panels++;
assert.match(b31Html,/Bikes allowed/);assert.match(b31Html,/No reservation required/);
assert.match(b31Html,/Published rule/);assert.match(b31Html,/specifies no individual bicycle reservation requirement/);
assert.doesNotMatch(b31Html,/reservation information remains unknown/);
console.log(JSON.stringify({bicycleCoveragePanels:1,totalPanels:panels}));

// Synthetic provider conditions exercise the actual service card and details.
for (const [text, expected] of [['Only folding bicycles are allowed.', 'Bikes not allowed · Folding bikes only'],
  ['Bicycles: bag required. Remove the front wheel; maximum packed size 120 × 90 cm.', 'Bikes allowed · Bag required']]) {
  const evidence=withTripInfoRule({permission:'unknown',fromId:train.fromId,toId:train.toId,departure:train.departure.toISOString(),service:train.service,operator:train.operator,
    source:{title:'Synthetic provider fixture',url:'https://example.test',checked:'2026-11-02'},conditions:[]},interpretBicycleAttributes([{code:'I_note',text,scope:'service'}]),'2026-11-02');
  const html=render(BicycleDetails,{leg:{...train,bicycleEvidence:evidence},profile:DEFAULT_FARE_PROFILE});panels++;
  assert.ok(html.includes(expected));assert.ok(html.includes(text));
  if (text.includes('bag required')) assert.match(html,/maximum packed size 120 × 90 cm/);
}
const stale=render(BicycleDetails,{leg:{...train,operator:'VBZ',category:'B',service:'31',departure:new Date('2027-02-27T10:00:00Z'),arrival:new Date('2027-02-27T10:10:00Z')},profile:DEFAULT_FARE_PROFILE});panels++;
assert.match(stale,/Bicycle rule needs updating/);assert.match(stale,/2027-02-26/);
const {default:PersonalSettingsFields}=await import('../src/PersonalSettingsFields.tsx');
const {guestSettings}=await import('../src/travellerProfiles.ts');
const {DEFAULT_BICYCLE}=await import('../src/travelProfile.ts');
const settings=render(PersonalSettingsFields,{value:guestSettings(),disabled:false,onChange:()=>{}});panels++;
assert.doesNotMatch(settings,/<option value="folding"|<option value="folded"/);
assert.match(settings,/Folding-bike exceptions are not included/);
assert.doesNotMatch(settings,/Configuration on public transport|Travelcard valid from|Travelcard valid through|Bicycle length · cm|Trailer width · cm|Other bicycle|Organized group \/ school \/ club journey|I can load, unload and stow|profile-hint/);
assert.match(settings,/<option value="with-trailer">Bicycle with trailer/);
assert.match(settings,/<option value="half-fare-regional">Half Fare \+ regional pass/);
assert.match(settings,/aria-label="About bicycle transport checks" aria-expanded="false"/);
const specialBikeSettings=render(PersonalSettingsFields,{value:{...guestSettings(),fare:{...guestSettings().fare,bicycle:{...DEFAULT_BICYCLE,kind:'tandem',trailer:'detached'}}},disabled:false,onChange:()=>{}});panels++;
assert.match(specialBikeSettings,/Bicycle length · cm/);assert.match(specialBikeSettings,/Trailer width · cm/);
const regionalSettings=render(PersonalSettingsFields,{value:{...guestSettings(),fare:{...guestSettings().fare,passenger:'half-fare',passValidThrough:'2025-12-31',otherPass:{name:'Regional & zones',operator:'Example',coverage:'1–2',validThrough:'2025-12-31'}}},disabled:false,onChange:()=>{}});panels++;
assert.match(regionalSettings,/<option value="half-fare-regional" selected=""/);
assert.match(regionalSettings,/Regional &amp; zones/);assert.match(regionalSettings,/Passenger card valid through 2025-12-31/);
console.log(JSON.stringify({packingAuditPanels:4,totalPanels:panels,status:'passed'}));

// Zentralbahn publishes a no-reservation policy even when the API omits VR/VH.
const zb={...train,operator:'ZB',category:'S',service:'S44',from:'Luzern',to:'Stans',fromId:'8505000',toId:'8508391',departure:new Date('2026-11-03T16:12:00Z'),arrival:new Date('2026-11-03T16:30:00Z')};
const zbHtml=render(BicycleDetails,{leg:zb,profile:DEFAULT_FARE_PROFILE});panels++;
assert.match(zbHtml,/No reservation required/);assert.match(zbHtml,/Published rule/);
assert.match(zbHtml,/rather than a no-reservation statement supplied for this departure/);
assert.doesNotMatch(zbHtml,/Reservation requirement not verified/);
const zbFare=render(FareDetails,{journey:{transitLegs:[zb]},profile:DEFAULT_FARE_PROFILE});panels++;
assert.match(zbFare,/CHF 15.00/);assert.match(zbFare,/Passenger/);
console.log(JSON.stringify({zentralbahnPanels:2,totalPanels:panels,status:'passed'}));

const {default:SbbJourneyLinks}=await import('../src/ui/SbbJourneyLinks.tsx');
for(const takeBike of [true,false]) {
  const html=render(SbbJourneyLinks,{legs:[train],takeBike,explain:true});panels++;
  assert.match(html,/Buy tickets on SBB\/CFF/); assert.match(html,/Stops and departure time are prefilled/);
  assert.match(html,/noopener noreferrer/); assert.match(html,/Confirm the connection/);
  if(takeBike) assert.match(html,/BIKE_TRANSPORT/); else assert.doesNotMatch(html,/BIKE_TRANSPORT/);
  assert.match(html,/passenger discount/);
  if(takeBike){assert.match(html,/add your bicycle/);assert.match(html,/filter does not add tickets or reserve space/);}
  else assert.doesNotMatch(html,/add your bicycle/);
}
assert.equal(render(SbbJourneyLinks,{legs:[{...train,mode:'bike'}],takeBike:true}), '');panels++;
const passengerOnlySbb = render(SbbJourneyLinks, { legs: [{ ...train, bicycleOnBoard: false }], takeBike: true, explain: true }); panels++;
assert.doesNotMatch(passengerOnlySbb, /BIKE_TRANSPORT|add your bicycle|with the bicycle filter/);
assert.match(passengerOnlySbb, /passenger only/);
const mixedSbb = render(SbbJourneyLinks, { legs: [{ ...train, bicycleOnBoard: false },
  { ...train, mode: 'stop', bicycleAction: 'collect' }, { ...train, bicycleOnBoard: true }], takeBike: true, explain: true }); panels++;
assert.match(mixedSbb, /bicycle filter only for sections taken with your bicycle/);
assert.match(mixedSbb, /passenger only/); assert.match(mixedSbb, /with bicycle/);
assert.equal((mixedSbb.match(/BIKE_TRANSPORT/g) ?? []).length, 1, 'Only the bicycle section has the SBB bicycle filter');
const unresolvedEvidence=withTripInfoRule({permission:'unknown',fromId:train.fromId,toId:train.toId,departure:train.departure.toISOString(),service:train.service,operator:'Unreviewed',
  source:{title:'Synthetic provider fixture',url:'https://example.test',checked:'2026-11-11'},conditions:[]},
  interpretBicycleAttributes([{code:'I_note',text:'Bicycles: advance booking may be required; contact the operator.',scope:'service'}]),'2026-11-11');
const unresolvedHtml=render(Quality,{journey:{transitLegs:[{...train,operator:'Unreviewed',bicycleEvidence:unresolvedEvidence}]},profile:DEFAULT_FARE_PROFILE,takeBikeOnTransit:true});panels++;
assert.match(unresolvedHtml,/resolved reservation requirement/);assert.match(unresolvedHtml,/no exact service reference/);
console.log(JSON.stringify({reservationAndSbbPanels:4,totalPanels:panels,status:'passed'}));

const {StationTransferClient}=await import('../src/stationTransferClient.ts');
const {handleStationTransfers}=await import('../server/stationTransferHandler.ts');
const transferFetch=(input,init)=>handleStationTransfers(new Request(new URL(String(input),'https://app.test'),init));
// Production-derived operator regression: both reservation and capacity are visible.
const operatorFixture=JSON.parse(readFileSync(new URL('../src/fixtures/operator-schwyz-2026-11-10.json',import.meta.url),'utf8'));
for(const name of ['B 507','S40']) {
  const raw=operatorFixture.legs.find(l=>l.service===name);
  const n=emptyNetwork();
  addOjpConnections(n,{legs:[{...raw,rule:interpretBicycleAttributes(raw.reference.attributes,raw.reference.bikeFiltered)}],checked:operatorFixture.checked,warnings:[]});
  await new StationTransferClient(transferFetch).hydrate(n,new AbortController().signal);
  const html=render(BicycleDetails,{leg:[...n.edges.values()][0].leg,profile:DEFAULT_FARE_PROFILE});panels++;
  assert.match(html,/No reservation required · Carriage subject to available space/);
  assert.match(html,/Available bicycle space/);assert.match(html,/Not confirmed/);
  if(name==='B 507'){assert.match(html,/Wheelchairs and pushchairs have priority/);assert.match(html,/www.aags.ch/);assert.match(html,/Published rule/);}
  else assert.match(html,/direkt.sob.ch/);
}
console.log(JSON.stringify({operatorReservationPanels:2,totalPanels:panels,status:'passed'}));
// The operator policy must still render when no dated bicycle attributes arrive.
for(const name of ['B 501','B 507','S31','S40']) {
  const raw=operatorFixture.legs.find(l=>l.service===name);
  const n=emptyNetwork();
  addOjpConnections(n,{legs:[{...raw,rule:undefined}],checked:operatorFixture.checked,warnings:[]});
  await new StationTransferClient(transferFetch).hydrate(n,new AbortController().signal);
  const html=render(BicycleDetails,{leg:[...n.edges.values()][0].leg,profile:DEFAULT_FARE_PROFILE});panels++;
  assert.match(html,/No reservation required · Carriage subject to available space/);
  assert.match(html,/Published rule/);
  assert.doesNotMatch(html,/Reservation requirement not verified/);
}
console.log(JSON.stringify({operatorPolicyWithoutTimetablePanels:4,totalPanels:panels,status:'passed'}));
const providerPolicies=JSON.parse(readFileSync(new URL('../src/fixtures/provider-reservation-policies-2026-11-10.json',import.meta.url),'utf8'));
const {carriageForLeg}=await import('../src/bicycleCarriage.ts');
for(const policy of providerPolicies.cases) {
  const leg={...train,...policy,departure:new Date('2026-11-10T11:00:00Z'),arrival:new Date('2026-11-10T11:30:00Z')};
  const html=render(BicycleDetails,{leg,profile:DEFAULT_FARE_PROFILE});panels++;
  assert.match(html,/no reservation required/i,policy.operator);
  assert.doesNotMatch(html,/Reservation requirement not verified/,policy.operator);
  if(carriageForLeg(leg).permission==='confirmed'){
    assert.match(html,/Published rule/,policy.operator);
    if(policy.inferred)assert.match(html,/specifies no individual bicycle reservation requirement/,policy.operator);
  }else{
    assert.match(html,/If bicycle carriage is permitted: no reservation required/,policy.operator);
    assert.doesNotMatch(html,/Published rule/,policy.operator);
  }
}
console.log(JSON.stringify({sharedProviderPolicyPanels:providerPolicies.cases.length,totalPanels:panels,status:'passed'}));
const reportedFallback=JSON.parse(readFileSync(new URL('../src/fixtures/reported-reservations-2026-11-10.json',import.meta.url),'utf8'));
const {searchSections}=await import('../src/searchTimetable.ts');
const {transitLegsFromSections}=await import('../src/itinerary.ts');
let reportedPanels=0;
for(const request of reportedFallback.requests) {
  const legs=searchSections(request.response).flatMap(transitLegsFromSections).filter(l=>l.mode==='transit');
  for(const leg of new Map(legs.map(l=>[l.operator+':'+l.service,l])).values()) {
    const html=render(BicycleDetails,{leg,profile:DEFAULT_FARE_PROFILE});panels++;reportedPanels++;
    assert.match(html,/No reservation required/);assert.match(html,/Published rule/);
    assert.doesNotMatch(html,/Reservation requirement not verified/);
  }
}
console.log(JSON.stringify({reportedFallbackPanels:reportedPanels,totalPanels:panels,status:'passed'}));

// Report-review regressions: reservation applicability and actionable gaps.
const peakLeg={...train,operator:'SBB',category:'S',service:'S5',to:'Jona',toId:'8503111',
  departure:new Date('2026-11-11T07:00:00+01:00'),arrival:new Date('2026-11-11T07:15:00+01:00')};
const peakHtml=render(BicycleDetails,{leg:peakLeg,profile:DEFAULT_FARE_PROFILE});panels++;
assert.match(peakHtml,/Peak-hour bicycle permission needs checking/);
assert.match(peakHtml,/If bicycle carriage is permitted: no reservation required/);
assert.doesNotMatch(peakHtml,/Published rule/);
for(const attributes of [[{code:'A__VN',text:'',scope:'service'}],[{code:'A__VN',text:'',scope:'service'},{code:'A__VR',text:'',scope:'service'}]]){
  const evidence=withTripInfoRule({permission:'unknown',fromId:peakLeg.fromId,toId:peakLeg.toId,departure:peakLeg.departure.toISOString(),service:peakLeg.service,operator:peakLeg.operator,
    source:{title:'Dated provider',url:'https://example.test',checked:'2026-11-11'},conditions:[]},interpretBicycleAttributes(attributes),'2026-11-11');
  const html=render(BicycleDetails,{leg:{...peakLeg,bicycleEvidence:evidence},profile:DEFAULT_FARE_PROFILE});panels++;
  assert.match(html,/Bikes not allowed/);assert.doesNotMatch(html,/Published rule|Bike-space reservation/);
  assert.doesNotMatch(html.split('<details class="info-disclosure">')[0],/Reserve a bicycle space before boarding/);
  assert.match(html,/Provider evidence — carriage restrictions above take precedence/);
}
for(const status of ['no-match','ambiguous','unmatched-section','unavailable','out-of-period']){
  const evidence={permission:'allowed',fromId:train.fromId,toId:train.toId,departure:train.departure.toISOString(),service:train.service,operator:'Unmapped',conditions:['Bicycles: advance booking may be required; contact the operator.'],prerequisites:{bikeReservation:'unknown',reservationUnspecified:false},
    source:{title:'Dated provider',url:'https://example.test',checked:'2026-11-11'},detailCheck:{status:'checked'},
    reservationTimetable:{status,edition:'20261030',validFrom:'2025-12-14',validThrough:'2026-12-12',source:{title:'HRDF',url:'https://opentransportdata.swiss',checked:'2026-11-02'}}};
  const html=render(BicycleDetails,{leg:{...train,operator:'Unmapped',ojp:{journeyRef:'test'},bicycleEvidence:evidence},profile:DEFAULT_FARE_PROFILE});panels++;
  assert.match(html,/Reservation requirement not verified/);assert.match(html,/Reservation timetable edition 20261030/);
  assert.match(html,/covers 2025-12-14 through 2026-12-12/);
  assert.match(html,/absent match is not an exemption/);
  if(status==='ambiguous')assert.match(html,/multiple possible matches/);
  if(status==='unmatched-section')assert.match(html,/could not match the exact boarded section/);
  if(status==='unavailable')assert.match(html,/unavailable for this check/);
}
console.log(JSON.stringify({reservationReportPanels:8,totalPanels:panels,status:'passed'}));

const echandens=JSON.parse(readFileSync(new URL('../src/fixtures/zurich-echandens-2026-11-11.json',import.meta.url),'utf8'));
for(const leg of searchSections(echandens.search.response,echandens.search.checked).map(transitLegsFromSections)[0].filter(l=>l.mode==='transit')){
  const html=render(BicycleDetails,{leg,profile:DEFAULT_FARE_PROFILE});panels++;
  assert.match(html,/no reservation required/i);assert.doesNotMatch(html,/Reservation requirement not verified/);
  if(leg.category==='B'){
    assert.match(html,/Bicycle carriage depends on peak hours/);
    assert.match(html,/<strong>Bicycle carriage depends on peak hours<\/strong>/);
    assert.match(html,/<small class="bicycle-carriage-note">If bicycle carriage is permitted: no reservation required<\/small>/);
    assert.match(html,/Carriage is subject to available space/);
  }
}
const defaultLeg={...train,operator:'Unmapped',category:'M',service:'M1',bicycleEvidence:{permission:'allowed',fromId:train.fromId,toId:train.toId,
  departure:train.departure.toISOString(),service:'M1',operator:'Unmapped',conditions:[],source:{title:'Dated provider',url:'https://example.test',checked:'2026-11-11'},
  prerequisites:{bikeReservation:'unknown'}}};
const defaultHtml=render(BicycleDetails,{leg:defaultLeg,profile:DEFAULT_FARE_PROFILE});panels++;
assert.match(defaultHtml,/No reservation required/);assert.match(defaultHtml,/General rule/);
assert.match(defaultHtml,/not an API-confirmed exemption/);
assert.match(defaultHtml,/Bicycle acceptance and available space must be checked separately/);
for(const [day,required] of [['2026-07-01',true],['2026-11-11',false]]){
  const leg={...train,category:'IC',service:'IC5',departure:new Date(day+'T12:00:00Z'),arrival:new Date(day+'T14:00:00Z')};
  const html=render(BicycleDetails,{leg,profile:DEFAULT_FARE_PROFILE});panels++;
  assert.match(html,required?/Reservation required/:/No reservation required/);
}
console.log(JSON.stringify({generalReservationPanels:6,totalPanels:panels,status:'passed'}));

// A no-reservation default must never become bus-carriage permission.
const unknownBus={...train,operator:'Unmapped',category:'B',service:'B424'};
const unknownBusHtml=render(BicycleDetails,{leg:unknownBus,profile:DEFAULT_FARE_PROFILE});panels++;
assert.match(unknownBusHtml,/<strong>Bicycle carriage not verified for this bus<\/strong>/);
assert.match(unknownBusHtml,/If bicycle carriage is permitted: no reservation required/);
assert.doesNotMatch(unknownBusHtml,/<strong>Bikes allowed/);
for(const [code,title] of [['A__VH','Bikes allowed · No reservation required'],['A__VR','Bikes allowed · Reservation required'],['A__VN','Bikes not allowed on this section']]){
  const evidence=withTripInfoRule({permission:'unknown',fromId:unknownBus.fromId,toId:unknownBus.toId,departure:unknownBus.departure.toISOString(),service:unknownBus.service,operator:unknownBus.operator,
    source:{title:'Synthetic dated bus fixture',url:'https://example.test',checked:'2026-11-11'},conditions:[]},interpretBicycleAttributes([{code,text:'',scope:'service'}]),'2026-11-11');
  const html=render(BicycleDetails,{leg:{...unknownBus,bicycleEvidence:evidence},profile:DEFAULT_FARE_PROFILE});panels++;
  assert.ok(html.includes(title));
  if(code==='A__VN')assert.doesNotMatch(html.split('<details class="info-disclosure">')[0],/No reservation required|Reserve a bicycle space/);
}
console.log(JSON.stringify({busPermissionPanels:4,totalPanels:panels,status:'passed'}));

// Total-price presentation must include the traveller, including partial fares.
const {default:JourneyPrice}=await import('../src/JourneyPrice.tsx');
const completePrice=render(JourneyPrice,{legs:[train],profile:DEFAULT_FARE_PROFILE});panels++;
assert.match(completePrice,/<b>Total · CHF 21.30 additional cost<\/b>/);
assert.match(completePrice,/Passenger: CHF 14.20.*Bicycle ticket: CHF 7.10.*Bicycle reservation: CHF 0.00/);
const unpricedPassenger={...train,from:'Bern',to:'Spiez',fromId:'8507000',toId:'8507483',category:'IC',service:'IC6',
  departure:new Date('2026-11-11T16:34:00Z'),arrival:new Date('2026-11-11T17:03:00Z')};
const partialPrice=render(JourneyPrice,{legs:[unpricedPassenger],profile:DEFAULT_FARE_PROFILE});panels++;
assert.match(partialPrice,/<b>Total needs a fare quote<\/b>/);
assert.match(partialPrice,/Passenger: Price to check.*Bicycle ticket: CHF 15.00.*Bicycle reservation: CHF 0.00/);
assert.doesNotMatch(partialPrice,/<b>[^<]*CHF 15.00/);
const passengerOnlyPrice=render(JourneyPrice,{legs:[train],profile:DEFAULT_FARE_PROFILE,takeBikeOnTransit:false});panels++;
assert.match(passengerOnlyPrice,/<b>Total · CHF 14.20 additional cost<\/b>/);
assert.match(passengerOnlyPrice,/Passenger: CHF 14.20/);assert.doesNotMatch(passengerOnlyPrice,/Bicycle/);
const splitPurchase=render(SbbJourneyLinks,{legs:[train,{...train,mode:'bike'},unpricedPassenger],takeBike:true,explain:true});panels++;
assert.match(splitPurchase,/Buy section 1 on SBB\/CFF/);assert.match(splitPurchase,/Buy section 2 on SBB\/CFF/);
assert.match(splitPurchase,/Each link covers a separate transport section/);assert.match(splitPurchase,/IC6/);assert.match(splitPurchase,/2026-11-11 17:34/);
console.log(JSON.stringify({completePriceAndPurchasePanels:4,totalPanels:panels,status:'passed'}));

// A discount must retain the baseline and never present test-estimate savings
// as a confirmed purchase-price reduction.
const {default:PassengerFareComparison}=await import('../src/ui/PassengerFareComparison.tsx');
const baselinePassenger=knownPrice(100,'Ordinary profile fare',source,{environment:'test',basis:'quoted'});
const dayPassenger=knownPrice(78,'Day Pass for the Half Fare Travelcard',source,{conditions:['Requires a valid Half Fare Travelcard']});
const discountComparison={baseline:baselinePassenger,selected:dayPassenger,cheaperAlternatives:[dayPassenger],savingChf:22};
const discountPanel=render(PassengerFareComparison,{comparison:discountComparison});panels++;
assert.match(discountPanel,/Estimated saving.*CHF 22.00/);
assert.match(discountPanel,/Compare with the baseline ticket/);
assert.match(discountPanel,/Ordinary profile fare/);
assert.match(discountPanel,/OJP test fare estimate/);
assert.match(discountPanel,/Bicycle tickets and reservations are separate/);
assert.match(discountPanel,/other deals may be available/);
const unchangedPanel=render(PassengerFareComparison,{comparison:{baseline:baselinePassenger,selected:baselinePassenger,cheaperAlternatives:[],savingChf:0}});panels++;
assert.equal(unchangedPanel,'');
const restrictedPassenger=knownPrice(40,'Supersaver <example>',source,{environment:'test',basis:'quoted',flexibility:'train-bound',availability:'capacity-limited'});
const optionsPanel=render(PassengerFareComparison,{comparison:{...discountComparison,selected:restrictedPassenger,cheaperAlternatives:[restrictedPassenger,dayPassenger],savingChf:60}});panels++;
assert.match(optionsPanel,/Supersaver &lt;example&gt;/);
assert.match(optionsPanel,/Other checked passenger tickets below the baseline/);
assert.match(optionsPanel,/Requires a valid Half Fare Travelcard/);
console.log(JSON.stringify({passengerComparisonPanels:3,totalPanels:panels,status:'passed'}));

// SBB profile confirmation must follow the actual traveller while its URL
// remains a timetable search, without pretending to transfer passenger details.
for(const [profile,takeBike,expected] of [
  [{...DEFAULT_FARE_PROFILE,age:42,passenger:'half-fare',travelClass:'first',annualBikePass:true},true,/age 42 · Half Fare · 1st class · 1 bicycle · annual Bike Pass/],
  [{...DEFAULT_FARE_PROFILE,age:27,passenger:'ga',gaClass:'second',travelClass:'first'},true,/age 27 · GA 2nd class · 1st class/],
  [{...DEFAULT_FARE_PROFILE,age:12,childCard:'junior',annualBikePass:true},false,/age 12 · Junior Travelcard · 2nd class · no bicycle on public transport/],
  [{...DEFAULT_FARE_PROFILE,age:0},false,/age 0 · under-six passenger/],
]) {
  const html=render(SbbJourneyLinks,{legs:[train],profile,takeBike});panels++;
  assert.match(html,expected);assert.match(html,/Profile to confirm in SBB \(not transferred\)/);
  assert.match(html,/Buy tickets on SBB\/CFF/);
  const href=html.match(/href="([^"]+)"/)[1].replaceAll('&amp;','&');
  const params=new URL(href).searchParams;
  assert.equal(params.has('selected_trip'),false);
  for(const key of ['age','passenger','halfFare','ga','class','travelClass','bicycle','annualBikePass'])assert.equal(params.has(key),false);
  if(!takeBike){assert.equal(params.has('attributes'),false);assert.doesNotMatch(html,/add your bicycle|annual Bike Pass/);}
}
const escapedSbbProfile=render(SbbJourneyLinks,{legs:[train],profile:{...DEFAULT_FARE_PROFILE,otherPass:{name:'<script>pass</script>'}},takeBike:false});panels++;
assert.match(escapedSbbProfile,/&lt;script&gt;pass/);assert.doesNotMatch(escapedSbbProfile,/<script>/);
console.log(JSON.stringify({sbbProfileHandoffPanels:5,totalPanels:panels,status:'passed'}));

const { default: SignedTripPreferences } = await import('../src/ui/TripPreferences.tsx');
for (const followSignedRoutes of [false, true]) {
  const html = render(SignedTripPreferences, {
    open: true, disabled: false, mode: 'baseline', routePreference: 'simplest', followSignedRoutes,
    cyclingAmount: { mode:'at-most', minutes:30 }, hills: { mode:'none', extraMinutes:15, maxUphillPercent:6 },
    bicycleScope:'allow-uncertain', endpoint:'none', cyclingPosition:'anywhere', takeBikeOnTransit:true,
    maxWalkingMinutes:30, onFollowSignedRoutes() {}
  });
  const toggle = html.match(/(<input[^>]*type="checkbox"[^>]*>)<span>Follow signed routes<\/span>/);
  assert.ok(toggle);
  assert.equal(toggle[1].includes('checked=""'), followSignedRoutes);
  assert.ok(html.indexOf('Cycling path') < html.indexOf('Follow signed routes'));
  panels++;
}
console.log(JSON.stringify({signedRoutePanels:2,totalPanels:panels,status:'passed'}));
