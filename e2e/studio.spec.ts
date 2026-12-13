// FOUNDRY Studio in a real browser: logic canvas editing, validation, projects and versions,
// import/export, recovery, reusable modules, wallet publishing, remixing and lineage.
import {readFile} from 'node:fs/promises';
import {test, expect, installWallet, publishApp as publishFromStudio, signIn} from './fixtures.ts';
import type {Locator, Page} from '@playwright/test';

const node = (page: Page, id: string) => page.locator(`[data-flow-node="${id}"]`);
const inHandle = (page: Page, id: string, port: string) => node(page, id).locator(`[data-port="${port}"] .react-flow__handle`);
const outHandle = (page: Page, id: string, port?: string) => node(page, id).locator(port ? `[data-out="${port}"] .react-flow__handle` : '.react-flow__handle.source').first();
async function drag(page: Page, from: Locator, to: Locator) {
  await page.waitForTimeout(400); // let fit-to-view finish moving nodes before measuring
  const a = (await from.boundingBox())!, b = (await to.boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, {steps: 10});
  await page.mouse.up();
}
const projectSpec = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem(`foundry.project.${new URLSearchParams(location.search).get('project')}`)!).spec);

test('logic canvas: typed connections, no cycles, undo/redo, duplicate, group, search and delete', async ({page}) => {
  await page.goto('/foundry/studio?blank=1');
  await page.locator('[data-lib="preset:solana-pools"]').click();
  await page.locator('[data-lib="node:filter_compare"]').click();
  await page.locator('#props [data-path="graph.0.config.field"]').selectOption('liquidity');
  await page.locator('[data-lib="node:aggregate"]').click();
  await page.locator('[data-lib="var:new"]').click();
  for (const id of ['pools1', 'filterCompare1', 'aggregate1', '$value1']) await expect(node(page, id)).toBeVisible();
  // A small graph gets the whole canvas: the minimap appears only from 9 nodes.
  await expect(page.locator('.react-flow__minimap')).toHaveCount(0);

  // Drag a variable onto the filter's numeric threshold port.
  await drag(page, outHandle(page, '$value1'), inHandle(page, 'filterCompare1', 'threshold'));
  await expect.poll(async () => (await projectSpec(page)).graph?.[0]?.inputs?.threshold).toBe('$value1');
  // A table cannot feed a number port, and the count (downstream of the filter) cannot feed it back.
  await drag(page, outHandle(page, 'pools1'), inHandle(page, 'filterCompare1', 'threshold'));
  await drag(page, outHandle(page, 'aggregate1'), inHandle(page, 'filterCompare1', 'threshold'));
  await expect.poll(async () => (await projectSpec(page)).graph?.[0]?.inputs?.threshold).toBe('$value1');
  await expect(page.locator('.react-flow__edge')).toHaveCount(3);

  // Undo and redo the connection.
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await projectSpec(page)).graph?.[0]?.inputs?.threshold).toEqual({value: 0});
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(async () => (await projectSpec(page)).graph?.[0]?.inputs?.threshold).toBe('$value1');

  // Duplicate, group, search, delete.
  await node(page, 'filterCompare1').click();
  await page.keyboard.press('ControlOrMeta+d');
  await expect(node(page, 'filterCompare2')).toBeVisible();
  await node(page, 'filterCompare1').click();
  await node(page, 'aggregate1').click({modifiers: ['ControlOrMeta']});
  await expect(page.locator('#props h3')).toHaveText('2 selected');
  await page.keyboard.press('ControlOrMeta+g');
  await expect(page.locator('[data-flow-group]')).toHaveCount(1);
  await page.locator('#props [data-path="canvas.groups.0.label"]').fill('Screen');
  await page.locator('#props [data-path="canvas.groups.0.label"]').press('Tab');
  await expect(page.locator('[data-flow-group]')).toContainText('Screen');
  await node(page, 'pools1').click();
  await page.keyboard.press('ControlOrMeta+f');
  await expect(page.getByLabel('Search nodes')).toBeFocused();
  await page.keyboard.type('aggregate');
  await page.keyboard.press('Enter');
  await expect(page.locator('#props h3')).toHaveText('Aggregate');
  await expect(node(page, 'pools1')).toHaveClass(/dim/);
  await page.getByLabel('Search nodes').fill('');
  await node(page, 'filterCompare2').click();
  await page.keyboard.press('Delete');
  await expect(node(page, 'filterCompare2')).toHaveCount(0);
  await expect.poll(async () => (await projectSpec(page)).graph.map((n: {id: string}) => n.id)).toEqual(['filterCompare1', 'aggregate1']);
});

test('invalid formulas are highlighted on the graph, listed with their path and block publishing', async ({page}) => {
  await page.goto('/foundry/studio?template=3'); // Liquidity Radar
  await node(page, 'liquid').click();
  const where = page.locator('#props [data-path="graph.0.config.where"]');
  await expect(where).toHaveValue('liquidity >= $minLiquidity');
  await where.fill('liquidity >= $minLiquidity and chnge >= 0');
  await where.press('Tab');
  await expect(page.locator('#diagnostics')).toContainText('graph.0.config.where');
  await expect(page.locator('#diagnostics')).toContainText('Unknown field "chnge"');
  await expect(node(page, 'liquid')).toHaveClass(/has-error/);
  await expect(page.locator('#props .fielderrors')).toContainText('chnge');
  await page.getByRole('button', {name: 'Publish…'}).click();
  await expect(page.locator('#publish-checklist')).toContainText('1 problem must be fixed');
  await expect(page.getByRole('button', {name: 'Publish immutable version'})).toBeDisabled();
  await page.getByRole('button', {name: 'Close'}).click();
  // Disallowed functions are rejected the same way.
  await where.fill('fetch("https://example.com")');
  await where.press('Tab');
  await expect(page.locator('#diagnostics')).toContainText('fetch');
  // Fix it through the Specification panel.
  await page.getByRole('tab', {name: 'Specification'}).click();
  const json = page.getByLabel('Specification JSON');
  await json.fill((await json.inputValue()).replace('fetch(\\"https://example.com\\")', 'liquidity >= $minLiquidity and abs(change) >= 1'));
  await page.getByRole('button', {name: 'Apply JSON'}).click();
  await page.getByRole('tab', {name: 'Problems'}).click();
  await expect(page.locator('#diagnostics')).toContainText('No problems');
  await expect(node(page, 'liquid')).not.toHaveClass(/has-error/);
});

test('graph-native template: inputs, conditional components, provenance in the studio preview', async ({page}) => {
  await page.goto('/foundry/play/3');
  await expect(page.getByRole('heading', {level: 1})).toHaveText('Liquidity Radar');
  await expect(page.locator('#experience .scatter svg circle').first()).toBeVisible();
  await expect(page.locator('#experience [data-cid="none"]')).toBeHidden();
  const input = page.getByLabel('Minimum liquidity (USD)');
  await input.fill('10000000');
  await input.press('Enter');
  await expect(page.locator('#experience [data-cid="none"]')).toBeVisible();
  await expect(page.locator('#experience [data-cid="footer"]')).toContainText('0 of 6 markets match');

  await page.goto('/foundry/studio?template=3');
  await expect(node(page, 'withTurnover')).toBeVisible();
  await page.getByRole('tab', {name: 'Preview'}).click();
  await page.locator('[data-testid="data-sources"] summary').click();
  await expect(page.locator('[data-testid="data-sources"]')).toContainText('synthetic fixture');
  await expect(page.locator('[data-testid="data-sources"]')).toContainText('withTurnover');
  // Historical mode is explicit about sources without history.
  await page.locator('#data-mode').selectOption('historical');
  await expect(page.locator('#status')).toContainText('provides latest observations only');
});

test('projects: autosave, versions, compare and restore, export and import, duplicate, recovery, private preview', async ({page}) => {
  await page.goto('/foundry/studio?template=2');
  const name = page.getByLabel('Application name');
  await name.fill('Compare desk');
  await expect(page.locator('#save-state')).toHaveText('Saved');
  const projectUrl = page.url();
  await page.getByRole('button', {name: 'Save version'}).click();
  await name.fill('Compare desk v2');
  await expect(page.locator('#save-state')).toHaveText('Saved');
  await page.getByRole('tab', {name: 'Versions'}).click();
  await page.getByRole('button', {name: 'Compare with current'}).click();
  await expect(page.locator('#compare')).toContainText('title');
  await page.getByRole('button', {name: 'Restore'}).click();
  await expect(name).toHaveValue('Compare desk');
  await page.getByRole('button', {name: 'Undo'}).click();
  await expect(name).toHaveValue('Compare desk v2');
  await page.getByRole('button', {name: 'Redo'}).click();
  await expect(name).toHaveValue('Compare desk');
  await expect(page.locator('#save-state')).toHaveText('Saved');

  // Private preview: the current project, full page, in this browser only.
  await page.goto(projectUrl.replace('/studio?', '/preview?'));
  await expect(page.locator('.notice').first()).toContainText('Private preview');
  await expect(page.getByRole('heading', {level: 1})).toHaveText('Compare desk');
  await expect(page.locator('#experience .metric').first()).toBeVisible();

  // Export the application file, then import it as a new project.
  await page.goto(projectUrl);
  await page.getByRole('tab', {name: 'Specification'}).click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', {name: 'Export application file'}).click()]);
  const file = JSON.parse(await readFile((await download.path())!, 'utf8'));
  expect(file.format).toBe('foundry-app');
  expect(file.spec.title).toBe('Compare desk');
  await page.goto('/foundry/studio');
  await page.locator('#import-app').setInputFiles({name: 'app.foundry.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file))});
  await expect(page).toHaveURL(/project=/);
  await expect(page.getByLabel('Application name')).toHaveValue('Compare desk');

  // Launcher: both projects listed; duplicate one.
  await page.goto('/foundry/studio');
  await expect(page.locator('#projects li')).toHaveCount(2);
  await page.locator('#projects li').first().getByRole('button', {name: 'Duplicate'}).click();
  await expect(page.locator('#projects li')).toHaveCount(3);
  await expect(page.locator('#projects')).toContainText('Compare desk (copy)');

  // Recovery: a damaged save falls back to the previous valid one.
  const id = new URL(projectUrl).searchParams.get('project')!;
  await page.evaluate(pid => localStorage.setItem(`foundry.project.${pid}`, '{"spec":{"version":3}}'), id);
  await page.goto(projectUrl);
  await expect(page.locator('#status')).toContainText('previous valid save was restored');
  await expect(page.getByLabel('Application name')).toHaveValue(/Compare desk/);

  // Work autosaved by v0.5 can still be resumed.
  await page.evaluate(() => localStorage.setItem('foundry:studio:autosave', JSON.stringify({type: 'foundry', version: 3, title: 'Unsaved idea', description: 'd', author: 'a', theme: 'mint', ui: {type: 'grid', id: 'root', children: []}})));
  await page.goto('/foundry/studio');
  await page.getByRole('link', {name: 'Resume unsaved work'}).click();
  await expect(page.getByLabel('Application name')).toHaveValue('Unsaved idea');
});

test('modules: save selected calculations as a versioned module and reuse it in another application', async ({page, browser}) => {
  await installWallet(page);
  await page.goto('/foundry');
  await page.getByRole('button', {name: 'Sign in with Solana'}).click();
  await expect(page.locator('#account-link')).toBeVisible();

  await page.goto('/foundry/studio?blank=1');
  await page.locator('[data-lib="preset:solana-pools"]').click();
  await page.locator('[data-lib="node:filter_compare"]').click();
  await page.locator('#props [data-path="graph.0.config.field"]').selectOption('liquidity');
  const threshold = page.locator('#props [data-path="graph.0.inputs.threshold.value"]');
  await threshold.fill('150000');
  await threshold.press('Tab');
  await page.locator('[data-lib="node:aggregate"]').click();
  await node(page, 'filterCompare1').click();
  await node(page, 'aggregate1').click({modifiers: ['ControlOrMeta']});
  await page.locator('#props summary', {hasText: 'Save as reusable module'}).click();
  await page.getByLabel('Module title').fill('Liquid pool count');
  await page.getByRole('button', {name: 'Save module (version 1)'}).click();
  await expect(page.locator('#status')).toContainText('Saved “Liquid pool count” as module version 1');

  // A new application uses the module: its typed input is connected like any node's.
  await page.goto('/foundry/studio?blank=1');
  await page.locator('[data-lib="preset:solana-pools"]').click();
  await page.locator('#lib-search').fill('liquid pool');
  await page.locator('[data-lib^="module:"]').click();
  await expect(page.locator('#props h3')).toContainText('Liquid pool count');
  await expect(page.locator('#props')).toContainText('Pinned');
  await page.locator('#props select[data-path*=".inputs."]').first().selectOption('pools1');
  await page.getByRole('tab', {name: 'Design'}).click();
  await page.locator('#lib-search').fill('');
  await page.locator('[data-lib="comp:metric"]').click();
  await expect(page.locator('#canvas [data-cid="metric1"] .metric')).toHaveText('4');
  await page.getByLabel('Application name').fill('Module powered');
  const href = await publishFromStudio(page);

  const visitor = await browser.newContext();
  try {
    const pub = await visitor.newPage();
    await pub.goto(href);
    await expect(pub.locator('#experience [data-cid="metric1"] .metric')).toHaveText('4');
  } finally { await visitor.close(); }
});

test('wallet: save to account, verified publishing, provenance signature, profile and drafts', async ({page}) => {
  const wallet = await installWallet(page);
  await page.goto('/foundry');
  await page.getByRole('button', {name: 'Sign in with Solana'}).click();
  const account = page.locator('#account-link');
  await expect(account).toHaveText(`Creator ${wallet.address.slice(0, 4)}…${wallet.address.slice(-4)}`);
  expect(wallet.signed[0]).toMatch(/wants you to sign in with your Solana account/);
  await account.click();
  await page.getByLabel('Display name').fill('Ada Market');
  await page.getByLabel('Bio').fill('I build screens.');
  await page.getByRole('button', {name: 'Save profile'}).click();
  await expect(page.locator('#account-link')).toHaveText('Ada Market');

  await page.goto('/foundry/studio?template=0');
  await page.getByRole('tab', {name: 'Design'}).click();
  await expect(page.locator('#props [data-path="author"]')).toHaveValue('Ada Market');
  await page.locator('.ws-actions > summary').click();
  await page.getByRole('button', {name: 'Save to account'}).click();
  await expect(page.getByRole('button', {name: 'Saved to account'})).toBeVisible();
  await page.getByRole('button', {name: 'Publish…'}).click();
  await expect(page.locator('#publish-checklist')).toContainText('Publishing as Ada Market (wallet verified)');
  await expect(page.locator('#publish-settings')).toContainText('Publication settings');
  await page.getByRole('button', {name: 'Publish immutable version'}).click();
  const href = (await page.getByRole('link', {name: 'Open public page'}).getAttribute('href'))!;
  await page.goto(href);
  await expect(page.locator('.app-head .verified').first()).toHaveText('Ada Market');
  await page.getByRole('button', {name: 'Sign statement with wallet'}).click();
  await expect(page.locator('#attested')).toHaveText(`statement signed by ${wallet.address}`);
  expect(wallet.signed.at(-1)).toMatch(/^FOUNDRY publication attestation v1\nPublication: [0-9a-f-]{36}\nContent: sha256:[0-9a-f]{64}/);

  await page.goto('/foundry/me');
  await expect(page.locator('.draft-list li')).toHaveCount(1);
  await page.locator('.draft-list').getByRole('link', {name: 'Open'}).click();
  await expect(page).toHaveURL(/studio\?project=/);
  await expect(page.getByLabel('Application name')).toHaveValue('Pulse');
  await page.goto('/foundry/me');
  await page.getByRole('button', {name: 'Sign out'}).click();
  await expect(page.getByRole('button', {name: 'Sign in with Solana'}).first()).toBeVisible();
});

test('remix: a published app opens as a new project; the original stays unchanged and lineage is recorded', async ({page}) => {
  await signIn(page);
  await page.goto('/foundry/studio?blank=1');
  await page.locator('[data-lib="preset:curated-assets"]').click();
  await page.locator('[data-lib="node:aggregate"]').click();
  await page.getByRole('tab', {name: 'Design'}).click();
  await page.locator('[data-lib="comp:metric"]').click();
  await page.getByLabel('Application name').fill('Momentum screen');
  const original = await publishFromStudio(page);
  await page.goto(original);
  await expect(page.locator('#experience [data-cid="metric1"] .metric')).toHaveText('6');
  await page.getByRole('button', {name: 'Remix in Studio'}).click();
  await expect(page).toHaveURL(/studio\?project=/);
  await expect(page.getByLabel('Application name')).toHaveValue('Momentum screen remix');
  await node(page, 'aggregate1').click();
  await page.locator('#props [data-path="graph.0.config.fn"]').selectOption('max');
  await page.locator('#props [data-path="graph.0.config.field"]').selectOption('change');
  const remix = await publishFromStudio(page);
  await page.goto(remix);
  await expect(page.locator('#experience [data-cid="metric1"] .metric')).not.toHaveText('6');
  await page.goto(original);
  await expect(page.locator('#experience [data-cid="metric1"] .metric')).toHaveText('6');
  await expect(page.locator('#family')).toContainText('Momentum screen remix');
  await expect(page.locator('#versions li')).toHaveCount(1); // publishing the remix never touched the original
});

test('logic canvas: large graphs get a minimap, small graphs the full width', async ({page}) => {
  await page.goto('/foundry/studio?template=0');
  await expect(page.locator('.react-flow__node').nth(8)).toBeVisible();
  await expect(page.locator('.react-flow__minimap')).toBeVisible();
});
