// Stored XSS sweep: every creator- and visitor-writable text field gets a markup payload, then each
// page that displays it is rendered in a real browser. A payload only counts as escaped if it shows up
// as text: any element carrying the marker attribute means markup was injected. The CSP would stop an
// injected script from running, so "did a script run" would miss injections; the marker check does not.
import {test, expect, signIn} from './fixtures.ts';
import {originals} from '../src/core/app/templates.ts';
import type {Page} from '@playwright/test';

const P = `"'><b data-xss>X</b>`;
const TEXT_KEYS = new Set(['title', 'description', 'label', 'text', 'markdown', 'content', 'caption', 'placeholder', 'helpText', 'help', 'emptyText', 'subtitle']);

/** Puts the payload into every human-readable string of a spec, leaving ids, types and expressions alone. */
function poison(value: unknown, key = ''): unknown {
  if (typeof value === 'string') return TEXT_KEYS.has(key) ? `${value.slice(0, 40)} ${P}` : value;
  if (Array.isArray(value)) return value.map(v => poison(v, key === 'options' ? 'label-holder' : ''));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, poison(v, k)]));
  return value;
}

async function injected(page: Page) {
  return page.evaluate(() => ({
    markers: document.querySelectorAll('[data-xss]').length,
    handlers: [...document.querySelectorAll('*')].filter(e => [...e.attributes].some(a => a.name.startsWith('on'))).map(e => e.outerHTML.slice(0, 80)),
    text: document.body.innerText.includes('data-xss'),
  }));
}

test('stored markup in every writable field renders as text on every page', async ({page, browser}) => {
  test.setTimeout(120_000);
  page.on('dialog', d => void d.accept());
  await signIn(page);
  const api = async (method: string, path: string, data?: unknown) => {
    const r = await page.request.fetch(path, {method, ...(data === undefined ? {} : {data})});
    expect(r.status(), `${method} ${path}: ${(await r.text()).slice(0, 200)}`).toBeLessThan(300);
    return r.json();
  };
  const spec = poison(structuredClone(originals[2]));
  const check = await api('POST', '/api/validate', {spec});
  expect(check.ok, JSON.stringify(check.diagnostics).slice(0, 300)).toBe(true);

  await api('PATCH', '/api/me', {displayName: `Ada ${P}`.slice(0, 40), bio: `Bio ${P}`});
  const profile = await api('PATCH', '/api/me/profile', {headline: `Head ${P}`});
  const {project} = await api('POST', '/api/projects', {spec});
  const pub = await api('POST', `/api/projects/${project.id}/publish`, {notes: `Notes ${P}`, tags: ['xss', 'probe']});
  const slug = pub.application.slug as string;
  await api('POST', `/api/projects/${project.id}/draft`, {spec: {...(spec as object), description: `Second ${P}`}, revision: 2}).catch(() => null);
  await page.request.post(`/api/projects/${project.id}/publish`, {data: {notes: `v2 ${P}`}});
  const collection = await api('POST', '/api/collections', {title: `Shelf ${P}`.slice(0, 60), description: `Desc ${P}`});
  await api('POST', `/api/collections/${collection.id}/items`, {slug});

  // A second account leaves a comment and a review.
  const other = await browser.newContext();
  try {
    const visitor = await other.newPage();
    await signIn(visitor);
    for (const [path, data] of [[`/api/apps/${slug}/comments`, {body: `Comment ${P}`}], [`/api/apps/${slug}/reviews`, {rating: 4, body: `Review ${P}`}]] as const) {
      const r = await visitor.request.post(path, {data});
      expect(r.status(), `${path}: ${(await r.text()).slice(0, 200)}`).toBeLessThan(300);
    }
  } finally { await other.close(); }

  const pages = ['/foundry', '/foundry/apps', `/foundry/apps?q=${encodeURIComponent(P)}`, `/foundry/a/${slug}`, `/foundry/a/${slug}/v/1`,
    '/foundry/dashboard', `/foundry/u/${profile.handle}`, `/foundry/collections/${collection.id}`, `/foundry/studio?server=${project.id}`, '/foundry/marketplace'];
  for (const url of pages) {
    await page.goto(url);
    await page.waitForLoadState('networkidle');
    if (url.includes('/a/')) {
      await page.getByRole('button', {name: 'Show changes'}).click().catch(() => {});
      await page.waitForTimeout(300);
    }
    const r = await injected(page);
    expect(r.markers, `${url}: injected markup`).toBe(0);
    expect(r.handlers, `${url}: inline handlers`).toEqual([]);
  }
  // The payload is visible as text where it was written (proves the sweep actually reached the content).
  await page.goto(`/foundry/a/${slug}`);
  await expect(page.locator('#comment-list')).toContainText('<b data-xss>');
  await expect(page.getByRole('heading', {level: 1})).toContainText('<b data-xss>');
  await expect(page.locator('#review-list')).toContainText('<b data-xss>');
  expect(JSON.stringify(spec).match(/data-xss/g)!.length, 'payloads planted in the spec').toBeGreaterThan(10);
});
