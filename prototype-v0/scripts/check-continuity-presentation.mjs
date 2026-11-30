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

const [SavedJourneys, BicycleStatus, JourneyPlan, ParkingChoices] = await Promise.all([
  '../src/ui/SavedJourneys.tsx', '../src/ui/BicycleStatus.tsx', '../src/JourneyPlan.tsx', '../src/ParkingChoices.tsx'
].map(async path => (await import(path)).default));
const { DEFAULT_OPTIONS } = await import('../src/model.ts');
const { zeroCycling } = await import('../src/cycling.ts');
const { saveJourney, emptyJourneyLibrary } = await import('../src/savedJourneys.ts');
const { navigationTrip } = await import('../src/navigation.ts');
const noop = () => {}, render = (c, p) => renderToStaticMarkup(h(c, p));
const origin = { lat: 47, lon: 8, label: 'Start' }, destination = { lat: 47, lon: 8.01, label: 'Finish' };
const start = new Date('2026-10-10T10:00:00Z'), at = n => new Date(+start + n * 60000);
const route = { ...zeroCycling(origin, destination), minutes: 10, points: [origin, destination], distanceKm: .8 };
const input = { key: 'sample', origin, destination, waypoints: [], start, options: DEFAULT_OPTIONS, mode: 'baseline', journey: null,
  cycling: { routes: [route], minutes: 10, arrival: at(10), distanceKm: .8 } };
const saved = saveJourney(emptyJourneyLibrary(), input, 0, '<script>ride</script>', 'one', start).journeys;
let panels = 0;
for (const busy of [false, true]) {
  const html = render(SavedJourneys, { journeys: saved, selectedName: 'My route', canSave: true, busy, notice: 'Saved on this device.',
    onSave: noop, onOpen: noop, onPlan: noop, onRename: noop, onDelete: noop }); panels++;
  assert.match(html, /Open itinerary/); assert.match(html, /Plan again/); assert.match(html, /do not sync/);
  assert.match(html, /&lt;script&gt;ride&lt;\/script&gt;/); assert.doesNotMatch(html, /<script>/);
  assert.match(html, /2026/); assert.match(html, /GPS starts only when you press Start/);
  if (busy) assert.match(html, /disabled=""/);
}
const facility = { id: 'park', ...origin, name: 'Station parking', type: 'BIKE_PARKING', operator: 'Source', traits: [], covered: null, capacity: null, publicAccess: true,
  openingHours: 'Mo-Fr 08:00-18:00', fee: true, tags: { maxstay: '30 minutes' } };
for (const parked of [null, { place: origin, parkedAt: start, collectionAt: at(90), facility }]) {
  const html = render(BicycleStatus, { parked, busy: false, notice: '', walkingMinutes: 30, onWalkingMinutes: noop, onRecordHere: noop, onReturn: noop, onCollected: noop }); panels++;
  if (parked) { assert.match(html, /walking and passenger public transport/); assert.match(html, /I have collected/); assert.match(html, /Mapped closed/); assert.match(html, /exceeds the mapped maximum/); assert.match(html, /not included in transport ticket prices/); }
  else assert.match(html, /use my location/);
}
const parking = render(ParkingChoices, { facilities: [{ ...facility, openingHours: '24/7', tags: {} }], targets: [{ key: 'destination', place: origin }],
  mapPoint: null, at: start, alongJourney: true, onLocate: noop, onPark: noop }); panels++;
assert.match(parking, /I’ve parked here/);
const station = (p, id) => ({ ...p, id, name: p.label, bikeMinutes: 0, distanceKm: 0 });
const train = { mode: 'transit', service: 'IR 15', from: origin.label, to: destination.label, fromPoint: origin, toPoint: destination,
  departure: at(3), arrival: at(20), departurePlatform: '1', arrivalPlatform: '2', serviceName: null, direction: null };
for (const cancelled of [false, true]) {
  const leg = { ...train, realtime: { checkedAt: start.toISOString(), estimatedDeparture: at(8).toISOString(), estimatedArrival: at(25).toISOString(), departurePlatform: '4', arrivalPlatform: '2',
    cancelled, departureCancelled: false, arrivalCancelled: false, undefinedDelay: false } };
  const journey = { id: 'live', startTime: start, departure: at(3), arrival: at(25), totalMinutes: 25, trainMinutes: 17, waitMinutes: 8, changes: 0, services: ['IR 15'],
    originStation: station(origin, 'a'), destinationStation: station(destination, 'b'), transitLegs: [leg], legsIncludeEndpoints: true };
  const html = render(JourneyPlan, { id: 'live', journey, origin, destination, takeBikeOnTransit: false, walkingOnly: true,
    realtime: { active: true, loading: false, failed: false, issues: [], refresh: noop } }); panels++;
  assert.match(html, /every 30 seconds/); assert.match(html, /Passenger-only section · no bicycle on this service/);
  assert.doesNotMatch(html, /recorded location|Leave your bicycle at|Bike actions:/);
  if (cancelled) assert.match(html, /Cancelled/); else assert.match(html, /(?:Delayed by |Last reported delay: )5 min/);
}
assert.equal(navigationTrip(input).stages.length, 1);
// The passenger prefix must not show bike restrictions or tell the traveller to
// push a bicycle that is still waiting at the declared collection location.
const passengerPrefix = { ...train, service: 'Passenger bus before collection', category: 'Bus',
  bicycleOnBoard: false, fromId: '8503000', toId: '8503504', departure: at(3), arrival: at(20),
  bicycleEvidence: { permission: 'prohibited', fromId: '8503000', toId: '8503504',
    departure: at(3).toISOString(), service: 'Passenger bus before collection', conditions: ['Bicycles prohibited.'],
    source: { title: 'Synthetic fixture', url: 'https://example.test', checked: '2026-11-25' } } };
const collect = { mode: 'stop', bicycleAction: 'collect', service: 'Collect your bicycle',
  from: 'Declared bicycle parking', to: 'Declared bicycle parking', fromPoint: destination, toPoint: destination,
  departure: at(23), arrival: at(23), departurePlatform: null, arrivalPlatform: null, serviceName: null, direction: null };
const foot = { ...train, mode: 'walk', service: 'Walk to bicycle parking', bicycleWithTraveller: false, departure: at(20), arrival: at(23) };
const afterCollection = { ...train, operator: 'SBB', service: 'IR35 after collection', category: 'IR',
  bicycleOnBoard: true, fromId: '8503504', toId: '8503000', departure: at(28), arrival: at(45) };
const pickupJourney = { id: 'pickup-transit', startTime: start, departure: at(3), arrival: at(45), totalMinutes: 45,
  trainMinutes: 34, waitMinutes: 8, changes: 1, services: ['Passenger bus before collection', 'IR35 after collection'],
  originStation: station(origin, '8503000'), destinationStation: station(destination, '8503504'),
  transitLegs: [passengerPrefix, foot, collect, afterCollection], legsIncludeEndpoints: true };
const pickupHtml = render(JourneyPlan, { id: 'pickup', journey: pickupJourney, origin, destination, takeBikeOnTransit: true }); panels++;
assert.match(pickupHtml, /Passenger-only section · no bicycle on this service/);
assert.match(pickupHtml, /Bike actions: Pick up at Declared bicycle parking/);
assert.match(pickupHtml, /Continue on foot/);
assert.match(pickupHtml, /Without bike/);
assert.doesNotMatch(pickupHtml, /Push your bicycle while walking|Bikes not allowed|Bicycles prohibited/);
assert.equal((pickupHtml.match(/class="service-requirements"/g) ?? []).length, 1,
  'Only the transport service after collection gets bicycle requirements');
const leave = { ...collect, bicycleAction: 'park', service: 'Leave a bike', from: 'Office', to: 'Office',
  bicycleWithTraveller: false, departure: at(46), arrival: at(46) };
const collectAgain = { ...collect, service: 'Pick up a bike', from: 'Home parking', to: 'Home parking',
  bicycleWithTraveller: true, departure: at(49), arrival: at(49) };
const withBike = { ...foot, service: 'Walk with the bike', bicycleWithTraveller: true, departure: at(45), arrival: at(46) };
const multipleActions = { ...pickupJourney, transitLegs: [...pickupJourney.transitLegs, withBike, leave, collectAgain], arrival: at(49) };
const multipleHtml = render(JourneyPlan, { id: 'multiple-actions', journey: multipleActions, origin, destination, takeBikeOnTransit: true }); panels++;
assert.match(multipleHtml, /Bike actions: Pick up at Declared bicycle parking → Leave at Office → Pick up at Home parking/);
assert.match(multipleHtml, /With bike/);
assert.doesNotMatch(multipleHtml, /first bicycle|second bicycle|then continue cycling|public transport before collection is passenger-only/);
for (const cyclingPosition of ['anywhere', 'start-only', 'end-only']) {
  const html = render(JourneyPlan, { id: `no-action-${cyclingPosition}`, journey: { ...pickupJourney, transitLegs: [passengerPrefix, foot] },
    origin, destination, takeBikeOnTransit: false, cyclingPosition }); panels++;
  assert.doesNotMatch(html, /Bike actions:|Leave your bicycle at|Collect your bicycle at|first bicycle|second bicycle/);
}
console.log(JSON.stringify({ passed: true, panels, checks: 'Saved itinerary date/actions/storage disclosure/escaping/busy state; parked bicycle collection, walking, closure and max-stay warnings; map park action; ordered pickup/leave summaries and per-leg bike status without inferred parking; actual delay/cancellation markup.', limitation: 'React server rendering only; interactive browser and physical-phone acceptance remain unverified.' }, null, 2));
