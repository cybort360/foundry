// Captures the observable behaviour of a FOUNDRY build as golden regression fixtures.
// Usage: node scripts/make-golden.js <path-to-v0.2-checkout> > tests/fixtures/golden-v0.2.json
// It was run once against the untouched v0.2 sources before the TypeScript migration.
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const dir = path.resolve(process.argv[2] ?? '.');
const load = (p) => import(pathToFileURL(path.join(dir, p)).href);
const {demoSnapshot} = await load('src/market.js');
const {validateSpec} = await load('src/spec.js');
const {renderApp} = await load('public/runtime.js');
const {apps} = await load('public/templates.js');
const {calc, filterRows} = await load('public/engine.js');
const w = (kind, title, metric, operation) => ({kind, title, metric, operation});
const extra = [
  {type:'foundry',title:'Blank',description:'d',author:'a',theme:'violet',source:'coins',filters:[],widgets:[w('metric','Market count','price','count')]},
  {type:'foundry',title:'Every op',description:'d',author:'a',theme:'blue',source:'pools',filters:[{metric:'volume',op:'lte',value:1500000}],widgets:[w('metric','avg','change','average'),w('metric','sum','liquidity','sum'),w('metric','max','price','max'),w('metric','missing','marketCap','average'),w('text','Some <b>text</b>','change','average'),w('chart','Range chart','range','average'),w('table','t','price','count')]},
  {type:'foundry',title:'Eq filter',description:'d',author:'a',theme:'amber',source:'coins',filters:[{metric:'price',op:'eq',value:160},{metric:'change',op:'gte',value:-100}],widgets:[w('metric','n','price','count'),w('table','t','price','count')]},
  {type:'foundry',title:'Empty',description:'d',author:'a',theme:'mint',source:'coins',filters:[{metric:'liquidity',op:'gte',value:0}],widgets:[w('metric','n','price','count'),w('metric','avg','price','average'),w('chart','c','change','average'),w('table','t','price','count')]},
];
const specs = [...apps, ...extra];
const snapshots = {};
for (const source of ['coins','pools']) for (const scenario of ['normal','storm','quiet']) snapshots[`${source}:${scenario}`] = demoSnapshot(source, scenario);
const cases = [];
for (const [i, spec] of specs.entries()) for (const scenario of ['normal','storm','quiet']) {
  const snapshot = snapshots[`${spec.source}:${scenario}`];
  const el = {innerHTML: ''};
  renderApp(el, spec, snapshot);
  const rows = filterRows(snapshot.rows, spec.filters);
  cases.push({spec: i, scenario, html: el.innerHTML, matched: rows.map(r => r.id),
    values: spec.widgets.map(x => x.kind === 'metric' ? calc(rows, x.metric, x.operation) : null)});
}
const invalid = [
  ['wrong type', {...apps[0], type:'mod'}], ['no widgets', {...apps[0], widgets:[]}],
  ['code widget', {...apps[0], widgets:[w('javascript','x','change','average')]}],
  ['too many filters', {...apps[0], filters: Array(7).fill({metric:'change',op:'gte',value:0})}],
  ['NaN threshold', {...apps[0], filters:[{metric:'change',op:'gte',value:'5'}]}],
  ['long title', {...apps[0], title:'x'.repeat(71)}], ['bad theme', {...apps[0], theme:'red'}],
];
const rejections = invalid.map(([name, s]) => { try { validateSpec(s); return [name, null]; } catch (e) { return [name, e.message]; } });
console.log(JSON.stringify({generatedFrom: 'FOUNDRY v0.2.0', specs, snapshots, validated: specs.map(validateSpec), cases, rejections}, null, 1));
