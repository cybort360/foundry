import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {icon, iconDataUrl, ICONS, type IconName} from '../../src/core/icons.ts';

test('icon() renders Hugeicons data as a decorative inline SVG', () => {
  const svg = icon('external');
  assert.match(svg, /^<svg class="icon" viewBox="0 0 24 24" width="1em" height="1em" fill="none" aria-hidden="true" focusable="false"><path d="M9 6\.65/);
  assert.match(svg, /stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1\.5"\/>/);
  assert.doesNotMatch(svg, /key=/);
  assert.match(icon('heart', {filled: true, cls: 'x'}), /class="icon icon-filled x"/);
  for (const name of Object.keys(ICONS) as IconName[]) assert.match(icon(name), /<path d="M/, name);
});

test('web/theme/icons.css holds exactly the Hugeicons data URLs', () => {
  const css = readFileSync(new URL('../../web/theme/icons.css', import.meta.url), 'utf8');
  const expected: [string, IconName, string?][] = [
    ['--icon-select', 'chevronDown', '#54575d'], ['--icon-select', 'chevronDown', '#b6b8bd'],
    ['--icon-chevron-right', 'chevronRight'], ['--icon-check', 'check'], ['--icon-cross', 'cross'], ['--icon-pending', 'pending'],
  ];
  for (const [prop, name, stroke] of expected) {
    const line = `${prop}: ${iconDataUrl(name, stroke)};`;
    assert.ok(css.includes(line), `icons.css is out of date; expected:\n${line}`);
  }
});
