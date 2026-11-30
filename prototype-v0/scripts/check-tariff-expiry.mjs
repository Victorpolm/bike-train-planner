import { existsSync,readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { MONITORED_ASSERTIONS,MONITORED_SOURCES,monitoredHealth } from '../src/monitoredSources.ts';
import { tariffHealth } from '../src/tariffSources.ts';
const supplied=process.argv.find(a=>a.startsWith('--on='))?.slice(5);
const now=supplied?new Date(supplied+'T12:00:00Z'):new Date();
if(!Number.isFinite(+now)||supplied&&(!/^\d{4}-\d{2}-\d{2}$/.test(supplied)||now.toISOString().slice(0,10)!==supplied))throw new Error('Use --on=YYYY-MM-DD');
const root=fileURLToPath(new URL('..',import.meta.url)),read=path=>JSON.parse(readFileSync(resolve(root,path),'utf8'));
const errors=[],ids=new Set(MONITORED_ASSERTIONS.map(s=>s.id));
if(ids.size!==MONITORED_ASSERTIONS.length)errors.push('Duplicate monitored assertion ID.');
for(const assertion of MONITORED_ASSERTIONS){
  for(const target of assertion.dependencies??[])if(!ids.has(target))errors.push(assertion.id+': missing dependency '+target);
  for(const consumer of assertion.consumers??[])if(!existsSync(resolve(root,consumer)))errors.push(assertion.id+': missing consumer '+consumer);
  for(const [label,day] of Object.entries({from:assertion.validFrom,through:assertion.validThrough,reviewBy:assertion.reviewBy,checked:assertion.checked})){
    if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||!Number.isFinite(Date.parse(day)))errors.push(assertion.id+': invalid '+label+' date');
  }
  if(assertion.validFrom>assertion.validThrough)errors.push(assertion.id+': reversed review interval');
}
const byId=id=>MONITORED_ASSERTIONS.find(s=>s.id===id);
// Compare small monitor metadata to actual consumed data. Never import these
// multi-megabyte bundles into the browser just to display a maintenance date.
const feeds=['server/data/bicycle-reservations.json','server/data/bicycle-reservations-2027.json'].map(path=>({path,feed:read(path).feed})).sort((a,b)=>a.feed.validFrom.localeCompare(b.feed.validFrom));
for(let i=1;i<feeds.length;i++)if(Date.parse(feeds[i].feed.validFrom)!==Date.parse(feeds[i-1].feed.validThrough)+86400000)errors.push('HRDF bundles overlap or have a gap; review edition selection.');
const hrdf=byId('hrdf-reservations');
if(hrdf?.validFrom!==feeds[0].feed.validFrom||hrdf?.validThrough!==feeds.at(-1).feed.validThrough||hrdf?.checked!==feeds.at(-1).feed.checked)errors.push('HRDF monitor disagrees with bundled feed periods/review date.');
const membership=read('src/bike-membership.json'),identity=read('src/operator-identities.json'),stops=read('server/data/official-stops.json');
if(byId('national-membership')?.validThrough!==membership.validThrough||byId('national-membership')?.checked!==membership.source.checked)errors.push('National membership monitor disagrees with consumed data.');
if(byId('operator-identities')?.checked!==identity.checked)errors.push('Identity monitor disagrees with the imported dataset review date.');
if(byId('official-stop-index')?.validThrough!==stops.reviewedThrough||byId('official-stop-index')?.checked!==stops.source.retrievedAt.slice(0,10))errors.push('Official stop-index monitor disagrees with the consumed snapshot horizon.');
const health=monitoredHealth(now),due=health.filter(s=>s.state!=='current');
const report={on:now.toISOString().slice(0,10),credentialCheck:false,automaticScheduleChanged:false,
  uniqueUrls:MONITORED_SOURCES.length,assertions:MONITORED_ASSERTIONS.length,
  counts:{current:health.filter(s=>s.state==='current').length,reviewDue:health.filter(s=>s.state==='review-due').length,expired:health.filter(s=>s.state==='expired').length},
  validationErrors:errors,datasets:{hrdf:feeds,identities:{checked:identity.checked,sha256:identity.inputSha256,currentKeys:Object.keys(identity.identities).length,datedKeys:Object.keys(identity.datedIdentities??{}).length},
    officialStops:{checked:stops.source.retrievedAt,reviewedThrough:stops.reviewedThrough,records:stops.source.records}},
  note:'Review bounds belong to app evidence, not OJP credentials or necessarily publisher expiry. Explicit published periods and legacy unbounded fallbacks are separate fields. Retrieval alone never renews them.',
  sources:health,assertionHealth:tariffHealth(now,60,MONITORED_ASSERTIONS)};
if(process.argv.includes('--json'))console.log(JSON.stringify(report,null,2));
else {
  console.log(`${report.uniqueUrls} URLs; ${report.assertions} consumed assertions; ${report.counts.current} current, ${report.counts.reviewDue} review due, ${report.counts.expired} outside review coverage.`);
  for(const {source,state,daysRemaining,urgency} of due)console.error(`${state} (${urgency}): ${source.title}; internal ${source.boundaryKind??'review'} through ${source.validThrough}; ${daysRemaining} days remain; ${source.url}`);
  for(const error of errors)console.error('Metadata error: '+error);
  if(due.length)console.error('Review the specific pending dependencies before renewing them. These dates do not describe API-key expiry. Do not extend coverage merely to make this check green.');
}
if(due.length||errors.length)process.exitCode=1;
