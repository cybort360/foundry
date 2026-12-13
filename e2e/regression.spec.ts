// Earlier versions in a real browser: converted originals, v0.2 numbers, legacy publications, live mode.
import {readFileSync} from 'node:fs';
import {test, expect} from './fixtures.ts';

const golden = JSON.parse(readFileSync(new URL('../tests/fixtures/golden-v0.2.json', import.meta.url), 'utf8'));
const legacy = JSON.parse(readFileSync(new URL('../tests/fixtures/legacy-publications.json', import.meta.url), 'utf8'));

test('discovery lists the first-party applications by tier and seeded v0.2 publications', async ({page}) => {
  await page.goto('/');
  await expect(page.getByRole('heading', {level: 1})).toContainText('Build your ownmarket tools.');
  await page.goto('/foundry/examples');
  const originals = page.locator('#template-library article');
  await page.locator('#template-library > summary').click();
  const titles = ['Pulse', 'Scout', 'Compare', 'Liquidity Radar', 'Trend Lab', 'Portfolio', 'Graveyard', 'Parity', 'Runway', 'Index', 'Market Story', 'Execution'];
  await expect(originals).toHaveCount(titles.length);
  for (const [i, title] of titles.entries()) await expect(originals.nth(i).getByRole('heading')).toHaveText(title);

  // Cards keep their URL positions: Graveyard is the seventh registered template.
  await expect(originals.nth(6).locator('a.cover')).toHaveAttribute('href', '/foundry/play/6');
  await page.locator('#marketplace > summary').click();
  const community = page.locator('#community article');
  // Other specs may publish to the same server first, so check the seeded ones are all listed.
  await expect.poll(() => community.count()).toBeGreaterThanOrEqual(legacy.length);
  for (const l of legacy) await expect(community.getByRole('heading', {name: l.spec.title, exact: true}).first()).toBeVisible();
  await expect(page.locator('#config')).toHaveText('Synthetic data');
});

// v0.5 replaces v0.2's fixed widgets with the declarative runtime, so markup is no longer
// byte-identical; what must not change are the numbers viewers see. The golden fixture's
// expected HTML still holds them: compare every metric value and chart bar in every scenario.
// The v0.2 specs themselves are imported through Studio (bare v1 specs are upgraded on import)
// and shown in the private preview.
test('v0.2 applications imported into Studio show the same numbers as v0.2 in all scenarios', async ({page}) => {
  const numbers = (html: string) => ({
    metrics: [...html.matchAll(/<div class="metric">([^<]*)<\/div>/g)].map(m => m[1]),
    bars: [...html.matchAll(/<div class="chartrow"><span>([^<]*)<\/span>.*?<span>([^<]*)<\/span><\/div>/g)].map(m => `${m[1]} ${m[2]}`),
  });
  for (const [index, spec] of golden.specs.slice(0, 3).entries()) {
    await page.goto('/foundry/studio');
    await page.locator('#import-app').setInputFiles({name: 'v02.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(spec))});
    await expect(page).toHaveURL(/project=/);
    await page.goto(page.url().replace('/studio?', '/preview?'));
    await expect(page.getByRole('heading', {level: 1})).toHaveText(spec.title);
    for (const scenario of ['normal', 'storm', 'quiet']) {
      await page.locator('#scenario').selectOption(scenario);
      await expect(page.locator("#status")).toHaveText("Ready");
      const expected = numbers(golden.cases.find((c: {spec: number; scenario: string}) => c.spec === index && c.scenario === scenario).html);
      await expect.poll(async () => numbers(await page.locator('#experience').innerHTML()).metrics.slice(0, expected.metrics.length), `${spec.title} / ${scenario} metrics`).toEqual(expected.metrics);
      expect(numbers(await page.locator('#experience').innerHTML()).bars.slice(0, expected.bars.length), `${spec.title} / ${scenario} bars`).toEqual(expected.bars);
    }
  }
});

test('v0.2 publications open, show their parent link and remain remixable', async ({page}) => {
  const remix = legacy.find((x: {parent: string | null}) => x.parent);
  await page.goto(`/foundry/p/${remix.id}`);
  await expect(page.getByRole('heading', {level: 1})).toHaveText(remix.spec.title);
  await expect(page.locator('#experience .metric').first()).toBeVisible();
  await page.getByRole('link', {name: 'Parent version'}).click();
  await expect(page).toHaveURL(new RegExp(`/foundry/p/${remix.parent}$`));
  await page.locator('#version summary').click();
  await expect(page.locator('#version-body')).toContainText('v1 (v0.2, upgraded to v3 at run time)');
  await expect(page.locator('#version-body')).toContainText('Anonymous; the creator name is self-declared');
  await page.getByRole('link', {name: 'Remix in Studio'}).click();
  await expect(page).toHaveURL(/studio\?project=/);
  await expect(page.getByLabel('Application name')).toHaveValue(`${legacy.find((x: {id: string}) => x.id === remix.parent).spec.title} remix`);
});

test('live mode without a server key reports the problem and never shows synthetic data as live', async ({page}) => {
  await page.goto('/foundry/play/0');
  await expect(page.locator('#experience .metric').first()).toBeVisible();
  await page.locator('#mode').selectOption('live');
  await expect(page.locator('#status')).toContainText('Set CG_API_KEY on the server');
  await expect(page.locator('#status')).toHaveClass(/error/);
  // Every component that depends on the source says the data is unavailable; no numbers are shown.
  await expect(page.locator('#experience [data-status]').first()).toBeVisible();
  await expect(page.locator('#experience')).toContainText('Unavailable');
  await expect(page.locator('#experience .metric')).toHaveCount(0);
  await expect(page.locator('#scenario')).toBeDisabled();
});

test('unknown templates and publications show a recoverable error', async ({page}) => {
  await page.goto('/foundry/play/99');
  await expect(page.locator('.notice.error')).toContainText('Template not found');
  await expect(page.getByRole('button', {name: 'Retry', exact: true})).toBeVisible();
  await page.goto('/foundry/p/00000000-0000-0000-0000-000000000000');
  await expect(page.locator('.notice.error')).toContainText('Publication not found');
  await page.getByRole('link', {name: 'Back to discovery'}).click();
  await expect(page).toHaveURL(/\/foundry$/);
});
