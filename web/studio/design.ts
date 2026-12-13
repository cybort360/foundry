// Visual mode: the interface canvas renders the application with the real runtime (live or
// synthetic data), in design mode: clicking selects a component, components and library items are
// dragged into containers (an indicator shows the insertion point), and the hierarchy tree mirrors
// the component tree with keyboard-accessible move controls. Edits go through the studio model.
import {esc} from '../../src/core/format.ts';
import {icon} from '../../src/core/icons.ts';
import {COMPONENT_TYPES} from '../../src/core/app/components.ts';
import * as M from './model.ts';
import type {StudioState} from './state.ts';

export const DRAG_COMPONENT = 'application/x-foundry-component';
export const DRAG_MOVE = 'application/x-foundry-move';

/** Hierarchy tree of the component tree (selection, move up/down/in/out, delete, duplicate). */
export function hierarchyHtml(st: StudioState): string {
  const sel = st.selection.kind === 'component' ? st.selection.ids[0] : undefined;
  const item = (c: M.Obj, depth: number): string => {
    const t = COMPONENT_TYPES.get(String(c.type));
    const kids = [...((c.children ?? []) as M.Obj[]), ...((c.tabs ?? []) as {children?: M.Obj[]}[]).flatMap(tb => tb.children ?? [])];
    const err = st.errorsAt(M.findComponent(st.spec, String(c.id))?.path ?? '~').length > 0;
    return `<li role="treeitem" aria-level="${depth}" aria-selected="${c.id === sel}"${kids.length ? ' aria-expanded="true"' : ''}><button type="button" class="tree-item${c.id === sel ? ' active' : ''}${err ? ' bad' : ''}" data-tree="${esc(String(c.id))}" style="padding-left:${8 + (depth - 1) * 14}px"><span>${esc(t?.label ?? String(c.type))}</span> <small>${esc(String(c.title ?? c.label ?? c.id))}</small></button>${kids.length ? `<ul role="group">${kids.map(k => item(k, depth + 1)).join('')}</ul>` : ''}</li>`;
  };
  return `<div class="row tree-tools" role="toolbar" aria-label="Arrange components"><button type="button" class="secondary small" data-tree-move="up" title="Move up (Alt+↑)" aria-label="Move up"${sel ? '' : ' disabled'}>${icon('up')}</button><button type="button" class="secondary small" data-tree-move="down" title="Move down (Alt+↓)" aria-label="Move down"${sel ? '' : ' disabled'}>${icon('down')}</button><button type="button" class="secondary small" data-tree-move="in" title="Into the container above (Alt+→)" aria-label="Move into container"${sel ? '' : ' disabled'}>${icon('right')}</button><button type="button" class="secondary small" data-tree-move="out" title="Out of its container (Alt+←)" aria-label="Move out of container"${sel ? '' : ' disabled'}>${icon('left')}</button><button type="button" class="secondary small" data-tree-move="duplicate" aria-label="Duplicate component"${sel ? '' : ' disabled'}>Copy</button><button type="button" class="secondary small" data-tree-move="delete" aria-label="Delete component"${sel && sel !== 'root' ? '' : ' disabled'}>Delete</button></div><ul class="tree" role="tree" aria-label="Component hierarchy">${item(st.spec.ui as M.Obj, 1)}</ul>`;
}

export function treeAction(st: StudioState, action: string): string | null {
  const id = st.selection.kind === 'component' ? st.selection.ids[0] : undefined;
  if (!id) return null;
  if (action === 'delete') { if (id === 'root') return 'The root layout cannot be deleted'; st.update(s => { M.removeComponent(s, id); }); st.select('app'); return null; }
  if (action === 'duplicate') { let n: string | null = null; st.update(s => { n = M.duplicateComponent(s, id); }); if (n) st.select('component', [n]); return null; }
  let ok = false;
  st.update(s => { ok = M.nudgeComponent(s, id, action as 'up' | 'down' | 'in' | 'out'); });
  return ok ? null : action === 'in' ? 'Place it below a container (section, grid, container or tabs) to move it in' : 'It cannot move further that way';
}

/** Canvas drop target under a pointer: the container and the index among its children. */
export function dropTarget(frame: HTMLElement, x: number, y: number, st: StudioState): {parent: string; index: number; bar: DOMRect | null} | null {
  const hit = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-cid]');
  if (!hit || !frame.contains(hit)) {
    const root = frame.querySelector<HTMLElement>('[data-cid]');
    return root ? {parent: root.dataset.cid!, index: Number.MAX_SAFE_INTEGER, bar: null} : null;
  }
  let container = hit;
  const isCont = (el: HTMLElement) => { const f = M.findComponent(st.spec, el.dataset.cid!); return !!f && M.isContainer(f.c); };
  // Over a non-container (or the edge of a container): insert next to it in its parent.
  if (!isCont(hit)) container = hit.parentElement?.closest<HTMLElement>('[data-cid]') ?? hit;
  const kids = [...container.querySelectorAll<HTMLElement>('[data-cid]')].filter(k => k.parentElement?.closest('[data-cid]') === container && !k.closest('[hidden]'));
  let index = kids.length, bar: DOMRect | null = null;
  for (const [i, k] of kids.entries()) {
    const r = k.getBoundingClientRect();
    const before = y < r.top + r.height / 2 && (x < r.right || y < r.top) || y >= r.top && y <= r.bottom && x < r.left + r.width / 2;
    if (before) { index = i; bar = new DOMRect(r.left, r.top - 3, r.width, 4); break; }
  }
  if (!bar) { const last = kids.at(-1)?.getBoundingClientRect(); const cr = container.getBoundingClientRect(); bar = last ? new DOMRect(last.left, last.bottom + 1, last.width, 4) : new DOMRect(cr.left + 8, cr.top + 30, cr.width - 16, 4); }
  return {parent: container.dataset.cid!, index, bar};
}

/** Wires drag-and-drop and click selection on a design canvas frame. */
export function wireCanvas(frame: HTMLElement, indicator: HTMLElement, st: StudioState, notify: (m: string, bad?: boolean) => void, insert: (item: string, parent: string, index: number) => void) {
  frame.addEventListener('click', e => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('[data-cid]');
    if ((e.target as HTMLElement).closest('button[data-tab]')) return; // tab switching stays live
    e.preventDefault();
    if (t) st.select('component', [t.dataset.cid!]);
  });
  frame.addEventListener('keydown', e => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('[data-cid]');
    if (t && (e.key === 'Enter' || e.key === ' ') && e.target === t) { e.preventDefault(); st.select('component', [t.dataset.cid!]); }
  });
  frame.addEventListener('dragstart', e => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('[data-cid]');
    if (!t || t.dataset.cid === 'root') { e.preventDefault(); return; }
    e.dataTransfer!.setData(DRAG_MOVE, t.dataset.cid!);
    e.dataTransfer!.effectAllowed = 'move';
  });
  const hide = () => { indicator.hidden = true; };
  frame.addEventListener('dragover', e => {
    const types = e.dataTransfer?.types ?? [];
    if (!types.includes(DRAG_COMPONENT) && !types.includes(DRAG_MOVE)) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = types.includes(DRAG_MOVE) ? 'move' : 'copy';
    const d = dropTarget(frame, e.clientX, e.clientY, st);
    if (!d?.bar) return hide();
    const host = indicator.offsetParent?.getBoundingClientRect() ?? new DOMRect();
    Object.assign(indicator.style, {left: `${d.bar.left - host.left}px`, top: `${d.bar.top - host.top}px`, width: `${d.bar.width}px`});
    indicator.hidden = false;
  });
  frame.addEventListener('dragleave', e => { if (!frame.contains(e.relatedTarget as Node)) hide(); });
  frame.addEventListener('drop', e => {
    hide();
    const add = e.dataTransfer?.getData(DRAG_COMPONENT), move = e.dataTransfer?.getData(DRAG_MOVE);
    if (!add && !move) return;
    e.preventDefault();
    const d = dropTarget(frame, e.clientX, e.clientY, st);
    if (!d) return;
    if (add) insert(add, d.parent, d.index);
    else if (move && move !== d.parent) {
      let ok = false;
      st.update(s => { ok = M.moveComponent(s, move, d.parent, d.index); });
      if (!ok) notify('A container cannot be moved inside itself', true);
      else st.select('component', [move]);
    }
  });
}
