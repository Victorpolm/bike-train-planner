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

const { default: EmptyResults } = await import('../src/ui/EmptyResults.tsx');
const { default: CyclingDetails } = await import('../src/CyclingDetails.tsx');
const { default: CyclingTerrainSummary } = await import('../src/CyclingTerrainSummary.tsx');
const { default: NearbyCyclingAccess } = await import('../src/ui/NearbyCyclingAccess.tsx');
const { DEFAULT_OPTIONS, emptyNetwork } = await import('../src/model.ts');
const { connectCyclingEndpoints } = await import('../src/endpointWalking.ts');
const { haversineKm } = await import('../src/routing.ts');
const render = (component, props) => renderToStaticMarkup(h(component, props));
const session = { network: emptyNetwork(), origin: {label:'Home', lat:47, lon:8}, destination: {label:'Work',lat:47.02,lon:8},
  start:new Date('2026-11-11T08:00:00Z'), options:DEFAULT_OPTIONS, baseline:{journeys:[],limited:false}, extended:null,
  client:{failures:0}, searchIncomplete:true };
let panels=0;
const html=render(EmptyResults,{session,mode:'baseline'});panels++;
assert.match(html,/role="status"/);assert.match(html,/The search was incomplete/);
assert.match(html,/not proof that no other journey exists/);assert.doesNotMatch(html,/cycling allowance excludes/);
const a={lat:47,lon:8},b={lat:47.02,lon:8},from={lat:46.996,lon:8};
const geometry=(x,y)=>({type:'LineString',coordinates:[[x.lon,x.lat],[y.lon,y.lat]]});
const route=await connectCyclingEndpoints({features:[{geometry:geometry(a,b),properties:{'track-length':haversineKm(a,b)*1000,'total-time':600}}]},from,b,undefined,
  async(x,y)=>({code:'Ok',routes:[{distance:haversineKm(x,y)*1000,duration:480,geometry:geometry(x,y),legs:[{steps:[{mode:'walking'}]}]}]}));
const details=render(CyclingDetails,{routes:[{label:'Start',route}],focus:null,onFocus:()=>{}});panels++;
assert.match(details,/Walk with your bicycle at the start/);assert.match(details,/walking\/pushing allowance/);
assert.match(details,/Bicycle handling and current access on this approach are unverified/);
assert.doesNotMatch(details,/for these dotted links/);
const terrain=render(CyclingTerrainSummary,{route});panels++;
assert.match(terrain,/Walking approach:/);assert.match(terrain,/bicycle handling on the pedestrian path is unverified/);
const nearbyPoint={lat:47.001,lon:8.001};
const nearbyFailure={from:session.origin,to:session.destination,kind:'off-network',message:'Approach unverified',
  nearbyAccess:{start:{point:nearbyPoint,name:'<script>entrance</script>',distanceM:135}}};
const choices=[];
const nearbyProps={failures:[nearbyFailure],origin:session.origin,destination:session.destination,
  onChoose:(side,point)=>choices.push({side,point})};
const nearbyHtml=render(NearbyCyclingAccess,nearbyProps);panels++;
assert.match(nearbyHtml,/connection to your requested point could not be verified/);
assert.match(nearbyHtml,/Use this starting point/);assert.match(nearbyHtml,/&lt;script&gt;/);
assert.deepEqual(choices,[],'Rendering must not move an endpoint');
const buttons=node=>!node||typeof node!=='object'?[]:[...(node.type==='button'?[node]:[]),
  ...[node.props?.children].flat(Infinity).flatMap(buttons)];
buttons(NearbyCyclingAccess(nearbyProps))[0].props.onClick();
assert.deepEqual(choices,[{side:'origin',point:nearbyPoint}]);
for(const origin of [{...session.origin,bicyclePickup:true},{...session.origin,bicycleAction:'collect'},
  {...session.origin,visit:{id:'fixed-place'}}]){
  assert.equal(render(NearbyCyclingAccess,{...nearbyProps,origin}),'');panels++;
}
assert.equal(render(NearbyCyclingAccess,{...nearbyProps,fixedBicycleStart:true}),'');panels++;
assert.equal(render(NearbyCyclingAccess,{...nearbyProps,origin:{...session.origin,lat:48}}),'');panels++;
assert.match(render(NearbyCyclingAccess,{...nearbyProps,disabled:true}),/disabled=""/);panels++;
console.log(JSON.stringify({panels,status:'verified'}));
