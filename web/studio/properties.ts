// Properties inspector. Forms come from the node and component registries (declared ports,
// parameters, accepted types) plus the closed list of style tokens, so every control edits a field
// the runtime reads. Inputs carry data-path (a spec path) and data-kind (how to parse the value).
import {esc} from '../../src/core/format.ts';
import {VAR_KINDS, STYLE_OPTIONS} from '../../src/core/app/spec.ts';
import {NODE_TYPES} from '../../src/core/app/nodes.ts';
import {COMPONENT_TYPES} from '../../src/core/app/components.ts';
import type {ParamDesc} from '../../src/core/app/params.ts';
import {varPortKind, type PortKind} from '../../src/core/app/types.ts';
import {ACCENTS} from '../ui.ts';
import * as M from './model.ts';
import type {StudioState} from './state.ts';

type Opt = [string, string];
const opts = (items: Opt[], val: unknown) => items.map(([v, l]) => `<option value="${esc(v)}"${String(v) === String(val ?? '') ? ' selected' : ''}>${esc(l)}</option>`).join('');
const sel = (path: string, items: Opt[], val: unknown, kind = 'text', aria = '') => `<select data-path="${esc(path)}" data-kind="${kind}"${aria ? ` aria-label="${esc(aria)}"` : ''}>${opts(items, val)}</select>`;
const inp = (path: string, v: unknown, kind = 'text', attrs = '') => `<input data-path="${esc(path)}" data-kind="${kind}" type="${kind === 'number' ? 'number' : kind === 'color' ? 'color' : 'text'}" value="${esc(v ?? '')}"${kind === 'number' ? ' step="any"' : ''} ${attrs}>`;
const area = (path: string, v: unknown, kind = 'text', rows = 2) => `<textarea data-path="${esc(path)}" data-kind="${kind}" rows="${rows}" spellcheck="false">${esc(v ?? '')}</textarea>`;
const lbl = (name: string, field: string, help = '') => `<label>${esc(name)}${field}${help ? `<small class="help">${esc(help)}</small>` : ''}</label>`;
const json = (v: unknown) => v === undefined ? '' : JSON.stringify(v);
const section = (title: string, body: string, open = true) => body ? `<details class="prop-section"${open ? ' open' : ''}><summary>${esc(title)}</summary><div class="stack">${body}</div></details>` : '';

export function bindingOptions(st: StudioState, accepts: readonly PortKind[], self?: string): Opt[] {
  const out: Opt[] = [['', '— not connected —']];
  const a = st.known;
  if (a) for (const n of a.nodes.values()) {
    if (n.id === self || a.owner?.has(n.id)) continue;
    const ports = Object.entries(n.outputs).filter(([, t]) => accepts.includes(t.kind));
    const single = Object.keys(n.outputs).length === 1;
    for (const [port, t] of ports) out.push([single ? n.id : `${n.id}.${port}`, `${n.id}${single ? '' : `.${port}`} · ${t.kind === 'table' ? `table (${t.fields.length} fields)` : t.kind}`]);
  }
  // Module nodes: their declared outputs.
  for (const [id, use] of a?.modules ?? []) for (const o of use.def.outputs) {
    const target = use.outputs.get(o.name)!, t = a!.nodes.get(target.split('.')[0]!)?.outputs[target.split('.')[1] ?? Object.keys(a!.nodes.get(target.split('.')[0]!)?.outputs ?? {})[0] ?? ''];
    if (t && accepts.includes(t.kind)) out.push([`${id}.${o.name}`, `${id}.${o.name} · ${o.label}`]);
  }
  for (const v of [...st.spec.inputs, ...st.spec.state]) if (accepts.includes(varPortKind(v.kind))) out.push([`$${v.id}`, `$${v.id} · variable`]);
  return out;
}

function paramField(st: StudioState, d: ParamDesc, path: string, value: unknown, inputs: M.Obj): string {
  const p = `${path}.${d.name}`;
  const fields = d.of ? M.fieldsOf(st.known, inputs[d.of]) : [];
  const vars = [...st.spec.inputs, ...st.spec.state];
  switch (d.kind) {
    case 'number': case 'int': return lbl(d.label, inp(p, value, 'number', `${d.min !== undefined ? `min="${d.min}"` : ''} ${d.max !== undefined ? `max="${d.max}"` : ''}`), d.help);
    case 'enum': return lbl(d.label, sel(p, d.options!.map(o => [o, o || '(none)']), value ?? d.default), d.help);
    case 'bool': return `<label class="check"><input type="checkbox" data-path="${esc(p)}" data-kind="bool"${value === true || (value === undefined && d.default === true) ? ' checked' : ''}> ${esc(d.label)}</label>`;
    case 'expr': return lbl(d.label, area(p, value), `Formula. ${fields.length ? `Fields: ${fields.map(f => f.name).join(', ')}. ` : ''}Variables: ${vars.map(v => `$${v.id}`).join(', ') || 'none'}.`);
    case 'field':
      if (d.name === 'var') return lbl(d.label, sel(p, [['', '— choose —'], ...vars.map(v => [v.id, `${v.label} ($${v.id}, ${v.kind})`] as Opt)], value));
      if (d.name === 'event') return lbl(d.label, sel(p, [['', '— choose —'], ...st.spec.events.map(e => [e.id, e.id] as Opt)], value));
      if (d.name === 'node') return lbl(d.label, sel(p, [['', '— choose —'], ...st.spec.graph.filter(n => n.type === 'module').map(n => [n.id, n.id] as Opt)], value));
      if (d.of && fields.length) return lbl(d.label, sel(p, [['', '— choose —'], ...fields.filter(f => !d.numeric || !['text', 'boolean', 'timestamp'].includes(f.type)).map(f => [f.name, `${f.label} (${f.name})`] as Opt)], value ?? d.default), d.help);
      return lbl(d.label, inp(p, value ?? d.default), d.help);
    case 'fields':
      if (d.of && fields.length) return `<fieldset class="columns"><legend>${esc(d.label)}</legend>${fields.map(f => `<label class="check"><input type="checkbox" data-field-of="${esc(p)}" value="${esc(f.name)}"${Array.isArray(value) && value.includes(f.name) ? ' checked' : ''}> ${esc(f.label)}</label>`).join('')}</fieldset>`;
      return lbl(d.label, inp(p, Array.isArray(value) ? value.join(', ') : '', 'list'), 'Comma-separated field names');
    case 'bindable': return lbl(d.label, inp(p, value ?? d.default, 'bindable'), d.help ?? 'A value, or $variable');
    case 'numbers': return lbl(d.label, inp(p, Array.isArray(value) ? value.join(', ') : '', 'numbers'), 'Comma-separated numbers');
    case 'schema': case 'rows': case 'options': return lbl(d.label, area(p, json(value), 'json', d.kind === 'rows' ? 5 : 3), 'JSON');
    default: return lbl(d.label, inp(p, value ?? d.default), d.help);
  }
}

function portField(st: StudioState, name: string, label: string, accepts: readonly PortKind[], multi: number | undefined, path: string, value: unknown, self?: string): string {
  if (multi) {
    const list = Array.isArray(value) ? value : value === undefined ? [] : [value];
    return `<fieldset class="ports"><legend>${esc(label)} <small>(${esc(accepts.join(' / '))})</small></legend>${[...list, ''].slice(0, multi).map((b, k) => sel(`${path}.${k}`, bindingOptions(st, accepts, self), b, 'binding-multi', `${label} ${k + 1}`)).join('')}</fieldset>`;
  }
  // A constant ({value}) shows as an editable number next to the connection choice.
  const constant = value && typeof value === 'object' && !Array.isArray(value) ? (value as {value?: unknown}).value : undefined;
  const choices = bindingOptions(st, accepts, self);
  if (accepts.includes('number')) choices.splice(1, 0, ['=const', 'constant value']);
  return `<div class="portfield">${lbl(`${label} (${accepts.join(' / ')})`, sel(path, choices, typeof value === 'string' ? value : constant !== undefined ? '=const' : '', 'binding', label))}${constant !== undefined ? lbl('Value', inp(`${path}.value`, constant, 'number', `aria-label="${esc(label)} value"`)) : ''}</div>`;
}

const errorList = (st: StudioState, prefix: string) => { const l = st.errorsAt(prefix); return l.length ? `<ul class="fielderrors" role="alert">${l.map(d => `<li>${esc(d.message)}</li>`).join('')}</ul>` : ''; };

function nodeForm(st: StudioState, id: string): string {
  const loc = M.locateNode(st.spec, id);
  if (!loc) return '';
  if (loc.section === 'conditions') {
    const c = st.spec.conditions[loc.index]!;
    return `<h3>Condition <code>@${esc(c.id)}</code></h3>${lbl('Name', inp(`${loc.path}.id`, c.id, 'id'))}${lbl('True when', area(`${loc.path}.when`, c.when))}${errorList(st, loc.path)}`;
  }
  if (loc.section === 'objects') {
    const o = st.spec.objects[loc.index]!;
    return `<h3>Market Object <code>${esc(o.id)}</code></h3>${lbl('Name', inp(`${loc.path}.id`, o.id, 'id'))}${lbl('Definition', area(`${loc.path}.definition`, JSON.stringify(o.definition, null, 2), 'json', 10), 'Validated against the Market Object schema and catalog')}${errorList(st, loc.path)}`;
  }
  const n = st.spec[loc.section][loc.index] as {id: string; type: string; inputs: M.Obj; config: M.Obj};
  const p = loc.path;
  if (n.type === 'module') {
    const use = st.known?.modules?.get(n.id), def = use?.def;
    const ports = def ? def.ports.map(port => portField(st, port.name, port.label, [port.kind as PortKind], undefined, `${p}.inputs.${port.name}`, n.inputs[port.name], n.id)).join('') : '<small class="help">Loading module…</small>';
    return `<h3>${esc(def?.title ?? 'Module')} <small class="muted">module ${esc(String(n.config.module))} · v${esc(String(n.config.version))}</small></h3>${lbl('Node id', inp(`${p}.id`, n.id, 'id'))}${def?.description ? `<p class="help">${esc(def.description)}</p>` : ''}${section('Inputs', ports)}${def ? section('Outputs', `<ul class="plain">${def.outputs.map(o => `<li><code>${esc(n.id)}.${esc(o.name)}</code> ${esc(o.label)}</li>`).join('')}</ul>`) : ''}${lbl('Version', inp(`${p}.config.version`, n.config.version, 'number', 'min="1"'), 'Pinned: a newer module version never changes this app until you choose it')}${errorList(st, p)}`;
  }
  const t = NODE_TYPES.get(n.type);
  const outs = st.known?.nodes.get(n.id)?.outputs;
  return `<h3>${esc(t?.label ?? n.type)}</h3><p class="help">${esc(t?.doc ?? '')}</p>${lbl('Node id', inp(`${p}.id`, n.id, 'id'))}${t?.inputs.length ? section('Inputs', t.inputs.map(port => portField(st, port.name, port.label, port.accepts, port.multi, `${p}.inputs.${port.name}`, n.inputs[port.name], n.id)).join('')) : ''}${section('Configuration', t?.params.map(d => paramField(st, d, `${p}.config`, n.config[d.name], n.inputs)).join('') ?? '')}${outs ? `<small class="help">Outputs: ${Object.entries(outs).map(([k, ty]) => `<code>${esc(k)}</code> ${esc(ty.kind)}${ty.kind === 'table' ? ` (${ty.fields.length} fields)` : ''}`).join(', ')}</small>` : ''}${errorList(st, p)}`;
}

function varForm(st: StudioState, id: string): string {
  const i = st.spec.inputs.findIndex(v => v.id === id);
  if (i < 0) return '';
  const v = st.spec.inputs[i]!, p = `inputs.${i}`, numeric = v.kind === 'number', withOptions = ['choice', 'timeframe', 'asset'].includes(v.kind);
  const readers = st.known?.readers.get(v.id) ?? [];
  return `<h3>Input variable <code>$${esc(v.id)}</code></h3><p class="help">A value viewers control. ${readers.length ? `Read by ${readers.map(r => `<code>${esc(r)}</code>`).join(', ')}.` : 'Not connected to any calculation yet.'}</p><div class="fieldgrid">${lbl('Name', inp(`${p}.id`, v.id, 'id'))}${lbl('Kind', sel(`${p}.kind`, VAR_KINDS.map(k => [k, k]), v.kind, 'var-kind'))}</div>${lbl('Label', inp(`${p}.label`, v.label))}<div class="fieldgrid">${lbl('Initial value', inp(`${p}.initial`, v.initial, numeric ? 'number' : v.kind === 'boolean' ? 'boolean' : 'text'))}${numeric ? lbl('Step', inp(`${p}.step`, v.step, 'number')) : ''}</div>${numeric ? lbl('Shown as', sel(`${p}.unit`, [['', 'Plain number'], ['USD', 'US dollars ($)'], ['%', 'Percent (%)']], v.unit ?? '')) : ''}${numeric ? `<div class="fieldgrid">${lbl('Minimum', inp(`${p}.min`, v.min, 'number'))}${lbl('Maximum', inp(`${p}.max`, v.max, 'number'))}</div>` : ''}${withOptions ? lbl('Options', area(`${p}.options`, (v.options ?? []).map(o => `${o.value}=${o.label}`).join('\n'), 'options', 3), 'One per line: value=label') : ''}${errorList(st, p)}`;
}

const STYLE_LABEL: Record<string, string> = {height: 'Height', text: 'Text size', weight: 'Weight', align: 'Alignment', tone: 'Value colour', background: 'Background', padding: 'Padding', gap: 'Gap between children', border: 'Border', mobile: 'On phones', desktop: 'On wide screens'};
const styleSel = (p: string, key: keyof typeof STYLE_OPTIONS, value: unknown) => lbl(STYLE_LABEL[key]!, sel(`${p}.style.${key}`, [['', 'Default'], ...STYLE_OPTIONS[key].filter(o => o !== 'default').map(o => [o, o] as Opt)], value, 'style', STYLE_LABEL[key]));

function componentForm(st: StudioState, id: string): string {
  const f = M.findComponent(st.spec, id);
  if (!f) return '';
  const c = f.c, t = COMPONENT_TYPES.get(String(c.type)), p = f.path, style = (c.style ?? {}) as M.Obj;
  const slots = t?.slots.map(s => portField(st, s.name, s.label, s.accepts, s.multi, `${p}.${s.name}`, c[s.name])).join('') ?? '';
  const params = t?.params.map(d => paramField(st, d, p, c[d.name], c)).join('') ?? '';
  let drives = '';
  if (t?.controls && typeof c.var === 'string') {
    const v = st.spec.inputs.find(x => x.id === c.var);
    const kinds: PortKind[] = v ? [varPortKind(v.kind)] : ['number'];
    const ports = M.controllablePorts(st.spec, kinds);
    const current = ports.find(x => x.bound === `$${c.var}`);
    drives = `${lbl('Drives calculation input', `<select data-connect-control="${esc(id)}" aria-label="Drives calculation input"><option value="">— choose an input —</option>${ports.map(x => `<option value="${esc(`${x.node}|${x.port}`)}"${x === current ? ' selected' : ''}>${esc(x.label)}${x.bound === `$${c.var}` ? ' (connected)' : ''}</option>`).join('')}</select>`, 'Binds this control’s variable to the input, so moving it recomputes the graph')}${v ? `<button type="button" class="secondary small" data-select-var="${esc(v.id)}">Edit range of $${esc(v.id)}</button>` : ''}`;
  }
  const parentCols = f.parent && f.parent.type === 'grid' ? Number(f.parent.columns ?? 2) : 1;
  return `<h3>${esc(t?.label ?? String(c.type))} <code>${esc(String(c.id))}</code></h3>${lbl('Component id', inp(`${p}.id`, c.id, 'component-id'))}
${section('Data', slots + drives)}
${section('Content', params)}
${section('Layout', `${f.parent ? lbl('Width in grid', sel(`${p}.style.colSpan`, [['', 'Automatic'], ...Array.from({length: parentCols}, (_, k) => [String(k + 1), `${k + 1} of ${parentCols} column${parentCols > 1 ? 's' : ''}`] as Opt)], style.colSpan, 'style-number')) : ''}${styleSel(p, 'height', style.height)}`)}
${section('Typography', styleSel(p, 'text', style.text) + styleSel(p, 'weight', style.weight) + styleSel(p, 'align', style.align), false)}
${section('Colours', styleSel(p, 'tone', style.tone) + styleSel(p, 'background', style.background) + styleSel(p, 'border', style.border) + `<div class="row">${lbl('Custom colour', inp(`${p}.style.color`, style.color ?? ACCENTS[String(st.spec.theme)] ?? ACCENTS.amber, 'color', 'aria-label="Custom colour"'))}${style.color ? `<button type="button" class="secondary small" data-clear="${esc(`${p}.style.color`)}">Clear</button>` : ''}</div>`, false)}
${section('Spacing', styleSel(p, 'padding', style.padding) + (t?.container ? styleSel(p, 'gap', style.gap) : ''), false)}
${section('Responsive', styleSel(p, 'mobile', style.mobile) + styleSel(p, 'desktop', style.desktop), false)}
${section('Visibility', lbl('Show only when', inp(`${p}.visibleWhen`, c.visibleWhen, 'text', 'placeholder="always"'), 'A condition such as $threshold > 0 or @isStormy'), false)}
${errorList(st, p)}`;
}

function appForm(st: StudioState): string {
  const s = st.spec;
  return `<h3>Application</h3>${lbl('Title', inp('title', s.title))}${lbl('Description', area('description', s.description))}<div class="fieldgrid">${lbl('Creator name', inp('author', s.author))}${lbl('Accent', sel('theme', Object.keys(ACCENTS).map(k => [k, k[0]!.toUpperCase() + k.slice(1)]), s.theme))}</div>
${section('Layout', `<div class="fieldgrid">${lbl('Columns', sel('ui.columns', [['1', '1'], ['2', '2'], ['3', '3'], ['4', '4']], (s.ui as M.Obj).columns ?? 2, 'number'))}${lbl('Density', sel('layout.density', [['comfortable', 'Comfortable'], ['compact', 'Compact']], s.layout.density))}</div><div class="fieldgrid">${lbl('Page width', sel('layout.width', [['narrow', 'Narrow'], ['wide', 'Wide'], ['full', 'Full']], s.layout.width))}${lbl('Surface', sel('layout.surface', [['paper', 'Paper'], ['graphite', 'Graphite']], s.layout.surface ?? 'paper'))}</div>`)}
${section('Refresh', `${lbl('Refresh', sel('refresh.mode', [['manual', 'Manual'], ['interval', 'Every interval']], s.refresh.mode))}${s.refresh.mode === 'interval' ? lbl('Interval (seconds, min 60)', inp('refresh.intervalSeconds', s.refresh.intervalSeconds, 'number', 'min="60" max="3600"')) : ''}`, false)}
${section('Conditions', `${s.conditions.map((c, i) => `<div class="rule">${lbl(`@${c.id} true when`, area(`conditions.${i}.when`, c.when))}<button type="button" class="secondary small" data-remove-item="${esc(c.id)}">Remove</button></div>`).join('')}<button type="button" class="secondary small" data-action="add-condition">+ Condition</button>`, false)}
${section('Events (buttons)', `<small class="help">Actions: {"set": "var", "to": "formula"}, {"toggle": "var"}, {"reset": "all"}, {"refresh": "all"}</small>${s.events.map((e, i) => `<div class="rule">${lbl('Event', inp(`events.${i}.id`, e.id, 'id'))}${lbl('Actions', area(`events.${i}.actions`, json(e.actions), 'json', 3))}${errorList(st, `events.${i}`)}</div>`).join('')}<button type="button" class="secondary small" data-action="add-event">+ Event</button>`, false)}
${errorList(st, 'title')}${errorList(st, 'description')}`;
}

export function propertiesHtml(st: StudioState): string {
  const {kind, ids} = st.selection;
  if (ids.length > 1) return `<h3>${ids.length} selected</h3><p class="help">Group them (Ctrl/⌘ G), duplicate (Ctrl/⌘ D) or delete them. Select one item to edit its properties.</p><div class="row"><button type="button" class="secondary small" data-action="group">Group</button><button type="button" class="secondary small" data-action="duplicate">Duplicate</button><button type="button" class="secondary small" data-action="delete">Delete</button></div>`;
  const id = ids[0];
  if (kind === 'node' && id) return nodeForm(st, id);
  if (kind === 'var' && id) return varForm(st, id);
  if (kind === 'component' && id) return componentForm(st, id);
  if (kind === 'group' && id) {
    const g = st.spec.canvas?.groups.find(x => x.id === id);
    if (g) { const i = st.spec.canvas!.groups.indexOf(g); return `<h3>Group</h3>${lbl('Label', inp(`canvas.groups.${i}.label`, g.label))}${lbl('Tone', sel(`canvas.groups.${i}.tone`, ['muted', 'accent', 'good', 'bad'].map(x => [x, x]), g.tone))}<p class="help">${g.nodes.length} nodes. Dragging the group moves them together.</p><button type="button" class="secondary small" data-action="ungroup">Ungroup</button>`; }
  }
  return appForm(st);
}

/** Parses an edited control's value and applies it as one undoable step. */
export function applyField(st: StudioState, t: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement): string | null {
  if (t.dataset.fieldOf) {
    const path = t.dataset.fieldOf, boxes = [...(t.closest('fieldset')?.querySelectorAll<HTMLInputElement>('[data-field-of]') ?? [])];
    st.update(s => M.setPath(s, path, boxes.filter(b => b.checked).map(b => b.value)));
    return null;
  }
  const path = t.dataset.path;
  if (!path) return null;
  const kind = t.dataset.kind ?? 'text', raw = t.value;
  let value: unknown = raw;
  switch (kind) {
    case 'number': value = raw.trim() === '' ? undefined : Number(raw); break;
    case 'bool': value = (t as HTMLInputElement).checked; break;
    case 'boolean': value = raw.trim() === 'true'; break;
    case 'json': try { value = raw.trim() ? JSON.parse(raw) : undefined; } catch { return 'That field must be valid JSON.'; } break;
    case 'list': value = raw.split(',').map(s => s.trim()).filter(Boolean); break;
    case 'numbers': value = raw.split(',').map(s => s.trim()).filter(Boolean).map(Number); break;
    case 'bindable': value = raw.trim() === '' ? undefined : /^-?\d+(\.\d+)?$/.test(raw.trim()) ? Number(raw) : raw.trim(); break;
    case 'style': value = raw || undefined; break;
    case 'style-number': value = raw ? Number(raw) : undefined; break;
    case 'color': value = /^#[0-9a-fA-F]{6}$/.test(raw) ? raw : undefined; break;
    case 'binding': value = raw === '=const' ? {value: 0} : raw || undefined; break;
    case 'binding-multi': {
      const parentPath = path.split('.').slice(0, -1).join('.'), index = Number(path.split('.').at(-1));
      st.update(s => { const list = [...((M.getPath(s, parentPath) as unknown[] | undefined) ?? [])]; if (raw) list[index] = raw; else list.splice(index, 1); M.setPath(s, parentPath, list.length ? list : undefined); });
      return null;
    }
    case 'options': value = raw.split('\n').map(l => l.trim()).filter(Boolean).map(l => { const [v, ...rest] = l.split('='); return {value: v!.trim(), label: (rest.join('=') || v!).trim()}; }); break;
    case 'var-kind':
      st.update(s => { const v = M.getPath(s, path.replace(/\.kind$/, '')) as M.Obj; v.kind = raw; v.initial = raw === 'number' ? 0 : raw === 'boolean' ? false : ''; for (const k of ['min', 'max', 'step', 'unit', 'options']) delete v[k]; if (raw === 'number') Object.assign(v, {min: 0, max: 100, step: 1}); if (['choice', 'timeframe'].includes(raw)) { v.options = [{value: 'a', label: 'A'}]; v.initial = 'a'; } });
      return null;
    case 'id': case 'component-id': {
      const old = String(M.getPath(st.spec, path) ?? ''), next = raw.trim();
      if (!/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(next)) return 'Ids start with a letter and use letters, digits or _ (max 32).';
      if (next !== old && (kind === 'id' ? M.allIds(st.spec) : M.componentIds(st.spec)).has(next)) return `"${next}" is already used.`;
      st.update(s => { M.setPath(s, path, next); if (kind === 'id' && old && old !== next) M.renameEverywhere(s, old, next, path.startsWith('inputs.') || path.startsWith('state.')); });
      if (st.selection.ids.includes(old)) st.select(st.selection.kind, st.selection.ids.map(x => x === old ? next : x));
      return null;
    }
    default: value = raw === '' && /\.(visibleWhen|caption|label|description)$/.test(path) ? undefined : raw;
  }
  st.update(s => {
    M.setPath(s, path, value);
    // Empty style objects are removed so the spec stays minimal.
    const m = /^(.*)\.style\.[a-zA-Z]+$/.exec(path);
    if (m) { const sty = M.getPath(s, `${m[1]}.style`) as M.Obj | undefined; if (sty && !Object.keys(sty).length) M.setPath(s, `${m[1]}.style`, undefined); }
  }, path);
  return null;
}
