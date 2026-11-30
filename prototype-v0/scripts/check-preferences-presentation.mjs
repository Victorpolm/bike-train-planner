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

const [TripPreferences, JourneyObjectives, CyclingAmountControl] = await Promise.all([
  '../src/ui/TripPreferences.tsx', '../src/ui/JourneyObjectives.tsx', '../src/ui/CyclingAmountControl.tsx',
].map(async path => (await import(path)).default));
const { DEFAULT_HILLS } = await import('../src/hills.ts');
const { cyclingAmountForPreset } = await import('../src/cyclingDuration.ts');
const { JOURNEY_OBJECTIVES } = await import('../src/journeyObjectives.ts');
const { TRIP_PRESETS } = await import('../src/tripPresets.ts');
const noop = () => {}, render = (component, props) => renderToStaticMarkup(h(component, props));
const plainText = html => html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
const associatedLabel = (html, text) => {
  const label = [...html.matchAll(/<label\b([^>]*)>([\s\S]*?)<\/label>/g)]
    .find(match => plainText(match[2]) === text);
  assert.ok(label, `A visible label identifies ${text}`);
  const id = label[1].match(/\bfor="([^"]+)"/)?.[1];
  assert.ok(id, `${text} remains associated with its input`);
  return { id, index: label.index };
};
function assertAccessibleHelp(html) {
  for (const label of html.matchAll(/<label\b[^>]*>[\s\S]*?<\/label>/g))
    assert.doesNotMatch(label[0], /<button\b/, 'Help buttons must not activate an input label');
  const helpButtons = [...html.matchAll(/<button\b([^>]*)>[\s\S]*?<\/button>/g)]
    .filter(match => /\baria-controls="/.test(match[1]));
  for (const [, attributes] of helpButtons) {
    assert.match(attributes, /\baria-label="[^"]+"/);
    assert.match(attributes, /\baria-expanded="false"/);
    const id = attributes.match(/\baria-controls="([^"]+)"/)[1];
    const panel = [...html.matchAll(/<[a-z]+\b[^>]*>/g)]
      .find(match => match[0].includes(`id="${id}"`));
    assert.ok(panel, 'A help control references its own disclosure');
    assert.match(panel[0], /\bhidden=""/, 'Explanatory help starts collapsed');
  }
  return helpButtons.length;
}
const defaults = { open: true, onOpenChange: noop, disabled: false, mode: 'baseline', hasWaypoints: false,
  bicycleScope: 'allow-uncertain', routePreference: 'simplest', cyclingAmount: cyclingAmountForPreset('commuter'), endpoint: 'none',
  takeBikeOnTransit: true, hills: DEFAULT_HILLS, climbOptimization: false,
  bicycleAtOrigin: true, rainMode: false, followSignedRoutes: false, onFollowSignedRoutes: noop,
  onMode: noop, onScope: noop, onRoute: noop, onCyclingAmount: noop, onEndpoint: noop,
  onBikeOnTransit: noop, onBicycleAtOrigin: noop, onRainMode: noop, onHills: noop, onClimbOptimization: noop };
let panels = 0;
assert.deepEqual(TRIP_PRESETS.commuter.objectives, ['fastest', 'less-effort']);
assert.deepEqual(TRIP_PRESETS.bikepacking.objectives, ['fewer-boardings', 'less-traffic']);
for (const profile of ['commuter', 'bikepacking', 'personalized']) {
  const value = profile === 'personalized' ? JOURNEY_OBJECTIVES : TRIP_PRESETS[profile].objectives;
  const html = render(JourneyObjectives, { value, preset: profile, disabled: false, onChange: noop });
  panels++;
  if (profile !== 'personalized') {
    assert.equal(html, '', 'Fixed presets do not expose an optimization section or controls');
    continue;
  }
  assert.match(html, /Optimize/);
  assert.match(html, /25%/); assert.match(html, /2 hours|2-hour/);
  assert.match(html, /Bike only is always shown/);
  assert.match(html, /excluding waiting at home/);
  assert.equal((html.match(/type="checkbox"/g) ?? []).length, 6);
  assert.equal((html.match(/checked=""/g) ?? []).length, 6);
  assert.doesNotMatch(html, /Least cycling/);
  assert.equal((html.match(/<span>Relaxed cycling<\/span>/g) ?? []).length, 1);
  assert.doesNotMatch(html, /<span>Less traffic<\/span>|<p\b|<small\b/);
  assert.match(html, /mapped road exposure, road and rail crossings/);
  assert.match(html, /exposed tram tracks across every cycling leg/);
  assert.match(html, /Crossing and track details may be missing/);
  assert.ok(assertAccessibleHelp(html) > 0, 'Objective explanations remain available on demand');
}
for (const mode of ['at-most', 'at-least', 'none']) {
  const html = render(TripPreferences, { ...defaults, cyclingAmount: { mode, minutes: 73 }, endpoint: 'both',
    hills: { ...DEFAULT_HILLS, mode: 'gentler' }, climbOptimization: true }); panels++;
  assert.match(html, /Terrain preference/);
  assert.doesNotMatch(html, /Extra categories|Less cycling or walking at|Reduce climbing/);
  assert.doesNotMatch(html, /Where to ride|Cycling placement|cycling-position/);
  assert.match(html, /Your selected goals still determine which complete journeys appear/);
  assert.match(html, /class="inline-help-content" hidden="">Across the whole journey/);
  assert.match(html, /Walking, pushing, carrying, waiting and facility visits do not count toward the cycling amount/);
  assert.match(html, /Walking has no separate duration cap/);
  assert.match(html, /<details class="terrain-preference"><summary>Terrain preference · gentler slopes/);
  assert.doesNotMatch(html, /I would like to cycle|How much cycling\?/);
  assert.equal((html.match(/How much cycling/g) ?? []).length, 1);
  assert.equal((html.match(/<input\b[^>]*type="checkbox"[^>]*checked=""/g) ?? []).length, 3);
  assert.match(html, /Prefer to avoid uphill slopes above/);
  assert.doesNotMatch(html, /Extra minutes allowed per cycling section|15%|15 minutes/);
  assert.doesNotMatch(html, /<p\b|<small\b/, 'Static preference notes are folded into help');
  assert.ok(assertAccessibleHelp(html) > 0);
  for (const label of ['At most', 'At least', 'No preference']) assert.ok(html.includes(label));
  if (mode === 'none') assert.doesNotMatch(html, /Cycling duration presets|value="73"/);
  else {
    assert.match(html, /aria-label="Cycling duration in minutes"/);
    assert.match(html, /value="73"/);
    for (const m of [20, 45, 90, 150]) assert.ok(html.includes(`${m} min`));
  }
}
for(const cyclingPosition of ['anywhere','start-only','end-only']) {
  const html=render(TripPreferences,{...defaults,cyclingPosition});panels++;
  assert.doesNotMatch(html,/Walking and pushing · up to|separate allowance|max="60"/);
  assert.match(html,/Allow my bicycle on public transport/);
  assert.doesNotMatch(html,/Where to ride|Cycling placement|Only before the first service|Only after the last service/);
  const parkedHtml=render(TripPreferences,{...defaults,cyclingPosition,takeBikeOnTransit:false});panels++;
  assert.match(parkedHtml,/Public transport is available only while you have no bike/);
  assert.match(parkedHtml, /disabled=""><strong>Extended/);
  assert.doesNotMatch(parkedHtml,/Use two bicycles|first boarding stop|second bicycle/);
}
for (const takeBikeOnTransit of [false, true]) {
  const html = render(TripPreferences, { ...defaults, bicycleAtOrigin: false, takeBikeOnTransit }); panels++;
  assert.match(html, /<input[^>]*id="bicycle-availability"[^>]*\/>/);
  assert.doesNotMatch(html.match(/<input[^>]*id="bicycle-availability"[^>]*\/>/)[0], /checked=/);
  assert.match(html, /Bike status stays the same until/);
  assert.match(html, /Pick up a bike or Park a bike at an intermediate stop/);
  assert.doesNotMatch(html, /Where is a bicycle waiting|data-bike-locations|Use two bicycles|after any intermediate stops/);
  assert.doesNotMatch(html, /Where to ride|Cycling placement/);
  assert.match(html, /The planner chooses where to cycle while a bike is with you/);
  assert.match(html, /An ordinary intermediate stop does not change bike status/);
  if (takeBikeOnTransit) {
    assert.match(html, /carriage rules apply only on services where a bike is with you/);
  } else assert.match(html, /Public transport is available only while you have no bike/);
}
const rainy = render(TripPreferences, { ...defaults, rainMode: true }); panels++;
assert.match(rainy, /name="rain-mode" checked=""/);
assert.match(rainy, /Firm gravel and compacted paths remain possible/);
assert.match(rainy, /not a weather forecast/);
assert.match(rainy, /one Preferred cycling comparison can use the same allowance/);
const relaxedPath = render(TripPreferences, { ...defaults, routePreference: 'lower-stress' }); panels++;
assert.match(relaxedPath, /<label for="cycling-path-preference">Cycling path<\/label>/);
assert.match(relaxedPath, /<select id="cycling-path-preference"/);
assert.doesNotMatch(relaxedPath, /aria-describedby="cycling-path-description"/);
assert.match(relaxedPath, /mapped road exposure, road and rail crossings/);
assert.match(relaxedPath, /exposed tram-track riding across all cycling legs/);
assert.doesNotMatch(relaxedPath, /stress weight|stress threshold|type="range"/);
const empty = render(CyclingAmountControl, { value: { mode: 'at-least', minutes: NaN }, disabled: false, onChange: noop }); panels++;
assert.doesNotMatch(empty, /NaN/); assert.match(empty, /required="" value=""/);
const disabled = render(TripPreferences, { ...defaults, disabled: true }); panels++;
assert.match(disabled, /class="cycling-amount" disabled=""/); assert.match(disabled, /class="terrain-controls" disabled=""/);

// Exercise the pure component callbacks; these are not browser event tests.
const nodes = element => !element || typeof element !== 'object' ? []
  : Array.isArray(element) ? element.flatMap(nodes) : [element, ...nodes(element.props?.children)];
let bicycleAtOrigin = true, rainMode = false;
const variableControls = () => nodes(TripPreferences({...defaults, bicycleAtOrigin, rainMode,
  onBicycleAtOrigin: value => { bicycleAtOrigin = value; }, onRainMode: value => { rainMode = value; }}));
variableControls().find(el => el.type === 'input' && el.props.id === 'bicycle-availability')
  .props.onChange({target:{checked:false}});
assert.equal(bicycleAtOrigin, false);
variableControls().find(el => el.type === 'input' && el.props.name === 'rain-mode')
  .props.onChange({target:{checked:true}});
assert.equal(rainMode, true);
assert.equal(bicycleAtOrigin, false, 'Rain changes do not change bicycle availability');
variableControls().find(el => el.type === 'input' && el.props.id === 'bicycle-availability')
  .props.onChange({target:{checked:true}});
assert.equal(bicycleAtOrigin, true);
assert.equal(rainMode, true, 'Availability changes retain the trip rain preference');
// Fixed presets expose no goal controls. Personalized still supports every objective.
let chosenObjectives = ['fastest'];
for(const objective of JOURNEY_OBJECTIVES.slice(1)) {
  const boxes=nodes(JourneyObjectives({value:chosenObjectives,preset:'personalized',disabled:false,onChange:next=>{chosenObjectives=next;}}))
    .filter(el=>el.type==='input'&&el.props.type==='checkbox');
  const box=boxes[JOURNEY_OBJECTIVES.indexOf(objective)];
  assert.equal(box.props.disabled,false);
  box.props.onChange({target:{checked:true}});
}
assert.deepEqual(chosenObjectives,JOURNEY_OBJECTIVES);
const oneObjective=nodes(JourneyObjectives({value:['fastest'],preset:'personalized',disabled:false,onChange:noop}))
  .filter(el=>el.type==='input'&&el.props.type==='checkbox');
assert.equal(oneObjective[0].props.disabled,true,'Keep at least one selected objective');
let chosenHills={...DEFAULT_HILLS};
const terrainNodes=()=>nodes(TripPreferences({...defaults,hills:chosenHills,onHills:next=>{chosenHills=next;}}))
  .filter(el=>el.type==='fieldset'&&el.props.className==='terrain-controls').flatMap(el=>nodes(el.props.children));
assert.equal(terrainNodes().some(el=>el.type==='input'&&el.props.type==='number'),false);
terrainNodes().find(el=>el.type==='input'&&el.props.type==='checkbox').props.onChange({target:{checked:true}});
assert.equal(chosenHills.mode,'gentler');
terrainNodes().find(el=>el.type==='input'&&el.props.type==='number').props.onChange({target:{valueAsNumber:7.5}});
assert.equal(chosenHills.maxUphillPercent,7.5);
terrainNodes().find(el=>el.type==='input'&&el.props.type==='checkbox').props.onChange({target:{checked:false}});
assert.equal(chosenHills.mode,'none');
assert.equal(terrainNodes().some(el=>el.type==='input'&&el.props.type==='number'),false);
assert.equal(nodes(TripPreferences(defaults)).some(el=>el.type==='input'&&el.props.type==='number'), false,
  'There is no standalone walking input; cycling duration remains in its own control');
let amount = { mode: 'at-most', minutes: 45 };
const amountNodes = () => nodes(CyclingAmountControl({ value: amount, disabled: false, onChange: next => { amount = next; } }));
amountNodes().find(el => el.type === 'select').props.onChange({ target: { value: 'at-least' } });
assert.deepEqual(amount, { mode: 'at-least', minutes: 45 });
amountNodes().find(el => el.type === 'button' && el.props.children[0] === 90).props.onClick();
assert.deepEqual(amount, { mode: 'at-least', minutes: 90 });
amountNodes().find(el => el.type === 'input').props.onChange({ target: { valueAsNumber: 73 } });
assert.equal(amount.minutes, 73);
amountNodes().find(el => el.type === 'select').props.onChange({ target: { value: 'none' } });
assert.equal(amountNodes().some(el => el.type === 'input'), false);
const [RouteFields, JourneyNavigation, PlannerForm, TripPresetPicker] = await Promise.all([
  '../src/ui/RouteFields.tsx', '../src/JourneyNavigation.tsx', '../src/ui/PlannerForm.tsx', '../src/ui/TripPresetPicker.tsx',
].map(async path => (await import(path)).default));
const { guestSettings } = await import('../src/travellerProfiles.ts');
const routeProps = { from: { text: 'Start' }, to: { text: 'Finish' }, vias: [], disabled: false, notice: '',
  onFrom: noop, onTo: noop, onVia: noop, onBicycleAction: noop, onReverse: noop, onAdd: noop, onRemove: noop, onMove: noop };
for (const loading of [false, true]) {
  const html = render(RouteFields, { ...routeProps, currentLocation: { onClick: noop, loading, notice: loading ? '' : 'Using your location · accuracy ±12 m.' } }); panels++;
  if (loading) assert.match(html, /disabled="" aria-busy="true"/);
  else {
    assert.equal((html.match(/From your location/g) ?? []).length, 1);
    assert.match(html, /role="status"/);
    const from = associatedLabel(html, 'From');
    assert.ok(html.indexOf('From your location') > from.index);
    assert.ok(html.indexOf('From your location') < html.indexOf(`<input id="${from.id}"`),
      'Geolocation is alongside the From label, before its input');
  }
  const to = associatedLabel(html, 'To');
  assert.ok(html.indexOf('+ Intermediate stop') < to.index, 'Add a stop comes before To');
  assert.match(html, /pick up or park a bike/);
  assert.match(html, /Start here/); assert.match(html, /Finish here/);
  assert.doesNotMatch(html, /Choose on map/);
  assert.ok(assertAccessibleHelp(html) > 0);
}
for (const bicycleAction of [undefined, 'collect', 'park']) {
  const html = render(RouteFields, { ...routeProps,
    vias: [{ id: 'first', value: { text: 'Station' }, bicycleAction }],
    currentLocation: { onClick: noop, loading: false, notice: '' } }); panels++;
  assert.equal((html.match(/<select/g) ?? []).length, 1, 'Actions belong only to intermediate stops');
  assert.match(html, /aria-label="Bike action at intermediate stop 1"/);
  assert.ok(html.includes(`<option value="${bicycleAction ?? ''}" selected="">`));
  for (const label of ['Keep current status', 'Pick up a bike', 'Park a bike']) assert.ok(html.includes(label));
  assert.ok(html.indexOf('Intermediate stop 1') < html.indexOf('+ Intermediate stop'));
  assert.ok(html.indexOf('+ Intermediate stop') < associatedLabel(html, 'To').index);
  assertAccessibleHelp(html);
}
let changedStop;
const actionControl = nodes(RouteFields({ ...routeProps,
  vias: [{ id: 'first', value: { text: 'Station' }, bicycleAction: 'collect' }],
  currentLocation: { onClick: noop, loading: false, notice: '' },
  onBicycleAction: (id, bicycleAction) => { changedStop = { id, bicycleAction }; },
})).find(el => el.type === 'select');
actionControl.props.onChange({ target: { value: 'park' } });
assert.deepEqual(changedStop, { id: 'first', bicycleAction: 'park' });
actionControl.props.onChange({ target: { value: '' } });
assert.deepEqual(changedStop, { id: 'first', bicycleAction: undefined });
const form = render(PlannerForm, { sections: { locations: null, departure: null, presets: null, preferences: null, objectives: null }, loading: false, locating: true, onSubmit: noop }); panels++;
assert.match(form, /type="submit" disabled="">Finding your location/);
assert.doesNotMatch(form, /data-planner-module=/, 'Absent modules do not leave empty rows');
const layeredForm=render(PlannerForm,{sections:{
  locations:h(RouteFields,{...routeProps,currentLocation:{onClick:noop,loading:false,notice:''}}),
  departure:null,
  presets:h(TripPresetPicker,{value:'personalized',disabled:false,onChange:noop,library:{profiles:[]},settings:guestSettings(),notice:'',onSelectProfile:noop}),
  preferences:h(TripPreferences,defaults),
  objectives:h(JourneyObjectives,{value:JOURNEY_OBJECTIVES,preset:'personalized',disabled:false,onChange:noop}),
},loading:false,onSubmit:noop});panels++;
assert.doesNotMatch(layeredForm, /1\. Journey|About journey planning/);
assert.ok(layeredForm.indexOf('data-planner-module="locations"')<layeredForm.indexOf('data-planner-module="preferences"'));
assert.ok(layeredForm.indexOf('Trip preferences')<layeredForm.indexOf('Optimize'));
assert.ok(layeredForm.indexOf('data-planner-module="objectives"')>layeredForm.indexOf('data-planner-module="preferences"'),
  'Optimization is its own module after trip constraints, outside the preset/profile module');
const nav = render(JourneyNavigation, { navigation: { following: null, notice: '' }, canStart: true, busy: false, realtime: {}, onStart: noop, onRecalculate: noop, onMap: noop }); panels++;
assert.match(nav, /Follow your journey/); assert.match(nav, /About following your journey/);
assert.match(nav, /class="inline-help-content" hidden="">Start asks for/);
assert.doesNotMatch(nav, /<details>|<p>Start asks/);
const profile = render(TripPresetPicker, { value: 'commuter', disabled: false, onChange: noop }); panels++;
assert.match(profile, /30 min(?:utes)? cycling/); assert.doesNotMatch(profile, /45 min(?:utes)? cycling/);
assert.doesNotMatch(profile, /Traveller profile|Saved traveller profiles|saved-trip-profiles/);
const appSource = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
assert.ok(appSource.indexOf('<PlannerForm') < appSource.indexOf('className="planner-saved-tools"'), 'Saved journeys and parking follow the search form in DOM and keyboard order');
assert.match(appSource, /<AppHeader[\s\S]*profile=\{[\s\S]*<ProfilePanel/);
assertAccessibleHelp(profile);
const SearchTimingSummary = (await import('../src/ui/SearchTimingSummary.tsx')).default;
assert.equal(render(SearchTimingSummary, { report: null }), ''); panels++;
for (const status of ['running', 'complete', 'limited', 'cancelled', 'failed']) {
  const html = render(SearchTimingSummary, { report: { status, elapsedMs: 1800, firstResultMs: 1200, firstTransitMs: null,
    refreshes: 4, reusedRefreshes: 2, solverCalls: 3, stages: { network: { calls: 2, milliseconds: 1600 }, solving: { calls: 1, milliseconds: 300 } } } }); panels++;
  assert.match(html, /<details class="search-notice search-timing">/); assert.match(html, /1\.20 s/); assert.match(html, /Not reached/);
  assert.match(html, /2 of 4 result updates reused/); assert.match(html, /Stages overlap/); assert.match(html, /before screen rendering/);
  assert.doesNotMatch(html, /<details[^>]* open=/);
}
console.log(JSON.stringify({ passed: true, panels, checks: 'Six Personalized objectives; fixed Commuter/Bikepacking goals with no optimization section; shared 25%/2h allowance in help; independent bike availability and carriage permission; explicit pickup/park selectors; add-stop order and retained map instructions; geolocation before the From input; 20/45/90/150 quick choices and every cycling-amount mode; no walking-limit input; accessible collapsed help outside labels; absent modules leave no empty rows; checkbox transitions and search-timing disclosure', limitation: 'Server rendering and callback checks only; interactive browser and physical-phone acceptance remain unverified.' }, null, 2));
