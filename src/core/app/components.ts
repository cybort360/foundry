// UI component registry. Like nodes, each component declares typed binding slots and declarative
// parameters, so the compiler can check every binding before the app runs.
import type {ParamDesc} from './params.ts';
import type {PortKind} from './types.ts';

export type ComponentGroup = 'layout' | 'output' | 'control';
export interface SlotDef { readonly name: string; readonly label: string; readonly accepts: readonly PortKind[]; readonly optional?: boolean; readonly multi?: number }

export interface ComponentType {
  readonly type: string;
  readonly group: ComponentGroup;
  readonly label: string;
  readonly doc: string;
  readonly slots: readonly SlotDef[];
  readonly params: readonly ParamDesc[];
  /** Layouts hold `children` (or `tabs: [{label, children}]` for tabs). */
  readonly container?: 'children' | 'tabs';
  /** Controls: the variable kinds they can edit. */
  readonly controls?: readonly string[];
}

const title = (required = true): ParamDesc => ({name: 'title', label: 'Title', kind: 'text', max: 80, required});
const control = (type: string, label: string, doc: string, kinds: readonly string[], extra: ParamDesc[] = [], slots: SlotDef[] = []): ComponentType =>
  ({type, group: 'control', label, doc, controls: kinds, slots, params: [{name: 'var', label: 'Variable', kind: 'field', required: true}, {name: 'label', label: 'Label', kind: 'text', max: 60}, ...extra]});

const LIST: ComponentType[] = [
  // Layout
  {type: 'grid', group: 'layout', label: 'Responsive grid', doc: 'Lays children out in up to 4 columns; collapses to one column on small screens.', container: 'children', slots: [], params: [{name: 'columns', label: 'Columns', kind: 'int', min: 1, max: 4, default: 2}]},
  {type: 'container', group: 'layout', label: 'Container', doc: 'Groups children in a panel.', container: 'children', slots: [], params: [title(false)]},
  {type: 'section', group: 'layout', label: 'Section', doc: 'A titled block with an optional description.', container: 'children', slots: [], params: [title(), {name: 'description', label: 'Description', kind: 'text', max: 300}]},
  {type: 'module_view', group: 'layout', label: 'Module view', doc: 'Shows the components of a fragment module used in the graph.', container: undefined, slots: [], params: [{name: 'node', label: 'Module node', kind: 'field', required: true}, title(false)]},
  {type: 'tabs', group: 'layout', label: 'Tabs', doc: 'Switchable tabs; each tab has a label and children.', container: 'tabs', slots: [], params: []},
  // Output
  {type: 'metric', group: 'output', label: 'Metric card', doc: 'One value with its unit; unavailable values show "—". Optionally "out of" a second number, for example 11 of 20 pools.', slots: [{name: 'value', label: 'Value', accepts: ['number', 'text', 'boolean']}, {name: 'total', label: 'Out of', accepts: ['number'], optional: true}], params: [title(), {name: 'caption', label: 'Caption', kind: 'text', max: 120}]},
  {type: 'table', group: 'output', label: 'Table', doc: 'Rows of a table.', slots: [{name: 'rows', label: 'Table', accepts: ['table']}], params: [title(), {name: 'columns', label: 'Columns', kind: 'fields', of: 'rows', maxItems: 12}, {name: 'limit', label: 'Rows shown', kind: 'int', min: 1, max: 500, default: 50},
    {name: 'sortable', label: 'Viewers can sort by clicking a column', kind: 'bool', default: false},
    {name: 'linkField', label: 'Link column', kind: 'field', of: 'rows', help: 'A column whose values open an on-chain or market record'},
    {name: 'linkTo', label: 'Link to', kind: 'enum', options: ['none', 'solana-account', 'solana-token', 'solana-transaction', 'geckoterminal-pool', 'coingecko-coin'], default: 'none'}]},
  {type: 'line', group: 'output', label: 'Line chart', doc: 'Time series (up to 4), or a table with a time/number field on x and a numeric field on y.', slots: [{name: 'series', label: 'Series', accepts: ['series'], optional: true, multi: 4}, {name: 'rows', label: 'Table', accepts: ['table'], optional: true}], params: [title(), {name: 'x', label: 'X field (tables)', kind: 'field', of: 'rows'}, {name: 'y', label: 'Y field (tables)', kind: 'field', of: 'rows', numeric: true}, {name: 'labels', label: 'Series labels (comma-separated)', kind: 'text', max: 120}]},
  {type: 'area', group: 'output', label: 'Area chart', doc: 'Like a line chart, filled to the baseline.', slots: [{name: 'series', label: 'Series', accepts: ['series'], optional: true, multi: 4}, {name: 'rows', label: 'Table', accepts: ['table'], optional: true}], params: [title(), {name: 'x', label: 'X field (tables)', kind: 'field', of: 'rows'}, {name: 'y', label: 'Y field (tables)', kind: 'field', of: 'rows', numeric: true}, {name: 'labels', label: 'Series labels (comma-separated)', kind: 'text', max: 120}]},
  {type: 'bar', group: 'output', label: 'Bar chart', doc: 'Horizontal bars of a numeric field per row (negative values shown in red).', slots: [{name: 'rows', label: 'Table', accepts: ['table']}], params: [title(), {name: 'value', label: 'Value field', kind: 'field', of: 'rows', numeric: true, required: true}, {name: 'label', label: 'Label field', kind: 'field', of: 'rows', default: 'name'}, {name: 'limit', label: 'Bars', kind: 'int', min: 1, max: 50, default: 20}]},
  {type: 'candles', group: 'output', label: 'Candlestick chart', doc: 'Open-high-low-close candles. Only accepts genuine OHLC data (never synthesized from a price series).', slots: [{name: 'data', label: 'Candles', accepts: ['ohlcv']}], params: [title()]},
  {type: 'scatter', group: 'output', label: 'Scatter plot', doc: 'Two numeric fields per row.', slots: [{name: 'rows', label: 'Table', accepts: ['table']}], params: [title(), {name: 'x', label: 'X field', kind: 'field', of: 'rows', numeric: true, required: true}, {name: 'y', label: 'Y field', kind: 'field', of: 'rows', numeric: true, required: true}, {name: 'label', label: 'Label field', kind: 'field', of: 'rows', default: 'name'}]},
  {type: 'progress', group: 'output', label: 'Progress indicator', doc: 'A value between a minimum and a maximum, shown as a bar.', slots: [{name: 'value', label: 'Value', accepts: ['number']}], params: [title(), {name: 'min', label: 'Minimum', kind: 'number', default: 0}, {name: 'max', label: 'Maximum', kind: 'number', default: 100}]},
  {type: 'indicator', group: 'output', label: 'Conditional indicator', doc: 'Shows one of two messages depending on a condition, and a third when it is unavailable.', slots: [{name: 'condition', label: 'Condition', accepts: ['boolean']}], params: [title(), {name: 'on', label: 'Text when true', kind: 'text', max: 120, default: 'Yes'}, {name: 'off', label: 'Text when false', kind: 'text', max: 120, default: 'No'}, {name: 'unknown', label: 'Text when unavailable', kind: 'text', max: 120, default: 'Unavailable'}, {name: 'tone', label: 'True means', kind: 'enum', options: ['good', 'bad', 'neutral'], default: 'good'}]},
  {type: 'text', group: 'output', label: 'Text', doc: 'Plain text. {{@node}} and {{$variable}} insert formatted values.', slots: [], params: [title(false), {name: 'text', label: 'Text', kind: 'text', max: 1000, default: ''}]},
  {type: 'markdown', group: 'output', label: 'Markdown', doc: 'Safe Markdown subset: headings, bold, italic, code, lists, https links. No HTML.', slots: [], params: [{name: 'source', label: 'Markdown', kind: 'text', max: 4000, required: true}]},
  // Controls (edit input variables)
  control('number_input', 'Number input', 'Edits a number variable within its bounds.', ['number']),
  control('slider', 'Slider', 'Edits a number variable between its minimum and maximum.', ['number']),
  control('select', 'Dropdown', 'Chooses one option. Options come from the variable, or from a table (value and label fields).', ['text', 'asset', 'timeframe', 'choice'],
    [{name: 'valueField', label: 'Option value field (table)', kind: 'field', of: 'options'}, {name: 'labelField', label: 'Option label field (table)', kind: 'field', of: 'options'}], [{name: 'options', label: 'Options table', accepts: ['table'], optional: true}]),
  control('toggle', 'Toggle', 'Switches a true/false variable.', ['boolean']),
  {type: 'button', group: 'control', label: 'Button', doc: 'Runs an event handler (set, toggle or reset variables, refresh data).', slots: [], params: [{name: 'label', label: 'Label', kind: 'text', max: 40, required: true}, {name: 'event', label: 'Event', kind: 'field', required: true}, {name: 'variant', label: 'Style', kind: 'enum', options: ['primary', 'secondary'], default: 'secondary'}]},
];

export const COMPONENT_TYPES: ReadonlyMap<string, ComponentType> = new Map(LIST.map(c => [c.type, c]));
