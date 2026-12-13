/**
 * Every interface icon in FOUNDRY comes from Hugeicons (free set, MIT, @hugeicons/core-free-icons).
 * The package stores each icon as a list of [tag, attributes] pairs, so one function turns any of them
 * into an inline SVG string for the server-rendered app pages and the site pages; Studio's React code
 * renders the same data as elements (web/studio/icon.tsx). So there is a single icon set.
 *
 * Icons inherit the text colour (stroke="currentColor") and are sized in em, so they follow the
 * button or link they sit in. They are decorative: the control around them carries the accessible name.
 */
import {
  Add01Icon, ArrowDown01Icon, ArrowDown02Icon, ArrowRight01Icon, ArrowLeft02Icon, ArrowRight02Icon, ArrowUp02Icon, ArrowUpRight01Icon,
  Cancel01Icon, CheckmarkBadge01Icon, FavouriteIcon, FullScreenIcon, MinusSignIcon, Redo02Icon,
  StarIcon, Tick02Icon, Undo02Icon,
  Database01Icon, FilterHorizontalIcon, ChartColumnIcon, Search01Icon, Layers01Icon,
} from '@hugeicons/core-free-icons';

type IconData = readonly (readonly [string, {readonly [key: string]: string | number}])[];

/** The icons the interface uses, named by what they mean here rather than by their shape. */
export const ICONS = {
  external: ArrowUpRight01Icon, // opens elsewhere (new tab, explorer, Studio)
  back: ArrowLeft02Icon,
  up: ArrowUp02Icon, down: ArrowDown02Icon, left: ArrowLeft02Icon, right: ArrowRight02Icon,
  undo: Undo02Icon, redo: Redo02Icon,
  check: Tick02Icon, cross: Cancel01Icon, pending: MinusSignIcon,
  verified: CheckmarkBadge01Icon,
  heart: FavouriteIcon, star: StarIcon,
  chevronDown: ArrowDown01Icon, chevronRight: ArrowRight01Icon, // select menus, disclosure summaries
  zoomIn: Add01Icon, zoomOut: MinusSignIcon, fit: FullScreenIcon,
  database: Database01Icon, filter: FilterHorizontalIcon, chart: ChartColumnIcon, search: Search01Icon, layers: Layers01Icon,
} satisfies Record<string, IconData>;

export type IconName = keyof typeof ICONS;

const kebab = (k: string) => k.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`);
const attr = (v: string | number) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;');

/**
 * Inline SVG markup for a Hugeicons icon. `filled` paints the shape's inside too (a saved heart,
 * a given star), which the free set only offers as outlines.
 */
export function icon(name: IconName, opts: {filled?: boolean; cls?: string} = {}): string {
  const body = (ICONS[name] as IconData).map(([tag, a]) =>
    `<${tag}${Object.entries(a).filter(([k]) => k !== 'key').map(([k, v]) => ` ${kebab(k)}="${attr(v)}"`).join('')}/>`).join('');
  const cls = `icon${opts.filled ? ' icon-filled' : ''}${opts.cls ? ` ${opts.cls}` : ''}`;
  return `<svg class="${cls}" viewBox="0 0 24 24" width="1em" height="1em" fill="none" aria-hidden="true" focusable="false">${body}</svg>`;
}

/** The same icon as a CSS url(), for places only CSS can reach (pseudo-elements, masks). */
export function iconDataUrl(name: IconName, stroke = '#000'): string {
  const svg = icon(name).replace(/ class="[^"]*"/, ' xmlns="http://www.w3.org/2000/svg"').replace(/currentColor/g, stroke);
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}
