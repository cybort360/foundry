import {test, expect, installWallet, publishApp, noHorizontalOverflow, freshKey} from './fixtures.ts';
import type {Page} from '@playwright/test';

type Harness = {register(name: string): void; unregister(name: string): void; legacy(name: string): void};
const walletEvent = (page: Page, action: keyof Harness, name: string) => page.evaluate(({action,name}) => (window as unknown as {__walletHarness: Harness}).__walletHarness[action](name), {action,name});
const picker = (page: Page) => page.getByRole('dialog', {name:'Choose your wallet'});

test('chooses Phantom instead of the first wallet, and preserves the choice across page loads', async ({page}) => {
  const wallet = await installWallet(page, undefined, {names:['Backpack','Phantom','Solflare']});
  await page.goto('/foundry');
  await page.getByRole('button', {name:'Sign in with Solana'}).click();
  await expect(picker(page).locator('[data-wallet]')).toHaveCount(3);
  expect(wallet.actions).toEqual([]);
  await noHorizontalOverflow(page);
  await page.screenshot({path:'.impeccable/review/wallet-chooser.png',animations:'disabled'});
  await page.setViewportSize({width:390,height:844});
  await noHorizontalOverflow(page);
  await page.screenshot({path:'.impeccable/review/wallet-chooser-phone.png',animations:'disabled'});
  await picker(page).getByRole('button', {name:'Phantom',exact:true}).click();
  await expect(page.locator('#account-link')).toBeVisible();
  expect(wallet.actions.map(x=>`${x.name}:${x.action}`)).toEqual(['Phantom:connect','Phantom:signIn']);
  await page.setViewportSize({width:1280,height:900});
  await page.goto('/foundry/studio?template=0');
  const href = await publishApp(page);
  await page.goto(href);
  // A missing remembered wallet must not silently switch to Backpack.
  await walletEvent(page,'unregister','Phantom');
  await page.getByRole('button',{name:'Sign statement with wallet'}).click();
  await expect(page.locator('.toast').last()).toContainText('selected wallet is unavailable');
  expect(wallet.actions.every(x=>x.name==='Phantom')).toBe(true);
  await walletEvent(page,'register','Phantom');
  await page.getByRole('button',{name:'Sign statement with wallet'}).click();
  await expect(page.locator('#attested')).toContainText(wallet.address);
  expect(wallet.actions.every(x=>x.name==='Phantom')).toBe(true);
  expect(wallet.actions.at(-1)?.action).toBe('signMessage');
});

test('cancellation contacts no wallet and a rejected connection allows another choice', async ({page}) => {
  const wallet = await installWallet(page, undefined, {names:['Backpack','Phantom']});
  await page.goto('/foundry/me');
  await page.locator('#sign-in-page').click();
  await expect(picker(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(picker(page)).toHaveCount(0);
  await expect(page.locator('#sign-in-page')).toBeEnabled();
  expect(wallet.actions).toEqual([]);
  await expect(page.locator('.toast')).toHaveCount(0);
  wallet.rejectedWallets.add('Backpack');
  await page.locator('#sign-in').click();
  await picker(page).getByRole('button',{name:'Backpack',exact:true}).click();
  await expect(page.locator('.toast').last()).toContainText('rejected');
  await expect(page.locator('#sign-in')).toBeEnabled();
  await page.locator('#sign-in').click();
  await picker(page).getByRole('button',{name:'Phantom',exact:true}).click();
  await expect(page.locator('#account-link')).toBeVisible();
  expect(wallet.actions.filter(x=>x.action==='signIn').map(x=>x.name)).toEqual(['Phantom']);
});

test('legacy Solflare remains selectable alongside standard wallets without duplicate providers', async ({page}) => {
  const wallet = await installWallet(page, undefined, {names:['Backpack']});
  await page.goto('/foundry');
  await walletEvent(page,'legacy','Solflare');
  await walletEvent(page,'legacy','Backpack');
  await page.locator('#sign-in').click();
  await expect(picker(page).locator('[data-wallet]')).toHaveCount(2);
  await picker(page).getByRole('button',{name:'Solflare',exact:true}).click();
  await expect(page.locator('#account-link')).toBeVisible();
  expect(wallet.actions.map(x=>`${x.name}:${x.action}`)).toEqual(['Solflare:connect','Solflare:signMessage']);
});

test('wallets with message signing but no signIn feature authenticate successfully', async ({page}) => {
  const wallet = await installWallet(page, undefined, {names:['Backpack','Solflare'],messageOnly:['Solflare']});
  await page.goto('/foundry');
  await page.locator('#sign-in').click();
  await picker(page).getByRole('button',{name:'Solflare',exact:true}).click();
  await expect(page.locator('#account-link')).toBeVisible();
  expect(wallet.actions.map(x=>`${x.name}:${x.action}`)).toEqual(['Solflare:connect','Solflare:signMessage']);
});

test('open chooser updates for late registration and wallet removal', async ({page}) => {
  const wallet = await installWallet(page, undefined, {names:[]});
  await page.goto('/foundry');
  await page.locator('#sign-in').click();
  await expect(picker(page)).toContainText('No compatible Solana wallet detected');
  await walletEvent(page,'register','Backpack');
  await expect(picker(page).getByRole('button',{name:'Backpack',exact:true})).toBeVisible();
  expect(wallet.actions).toEqual([]);
  await walletEvent(page,'register','Phantom');
  await walletEvent(page,'unregister','Backpack');
  await expect(picker(page).locator('[data-wallet]')).toHaveCount(1);
  await expect(picker(page).getByRole('button',{name:'Backpack',exact:true})).toHaveCount(0);
  await picker(page).getByRole('button',{name:'Phantom',exact:true}).click();
  await expect(page.locator('#account-link')).toBeVisible();
  expect(wallet.actions.every(x=>x.name==='Phantom')).toBe(true);
});


const openWalletMenu = async (page: Page) => { await page.locator('#wallet-menu > summary').click(); };

test('disconnect clears the session and saved wallet only after server confirmation', async ({page}) => {
  const wallet = await installWallet(page, undefined, {names:['Phantom']});
  await page.goto('/foundry');
  await page.locator('#sign-in').click();
  await expect(page.locator('#account-link')).toBeVisible();
  await page.route('**/api/auth/logout', route => route.fulfill({status:503,json:{error:'Sign-out temporarily unavailable'}}));
  await openWalletMenu(page);
  await page.getByRole('button',{name:'Disconnect',exact:true}).click();
  await expect(page.locator('.toast').last()).toContainText('Sign-out temporarily unavailable');
  expect((await (await page.request.get('/api/me')).json()).creator.wallet).toBe(wallet.address);
  expect(await page.evaluate(()=>sessionStorage.getItem('foundry:wallet-choice'))).toBe('standard:Phantom');
  expect(wallet.actions.some(x=>x.action==='disconnect')).toBe(false);
  await page.unroute('**/api/auth/logout');
  await openWalletMenu(page);
  await page.screenshot({path:'.impeccable/review/wallet-actions.png',animations:'disabled'});
  await page.setViewportSize({width:390,height:844});
  await noHorizontalOverflow(page);
  const menu = await page.locator('#wallet-menu > .stack').boundingBox();
  expect(menu!.x).toBeGreaterThanOrEqual(0);
  expect(menu!.x + menu!.width).toBeLessThanOrEqual(390);
  await page.screenshot({path:'.impeccable/review/wallet-actions-phone.png',animations:'disabled'});
  await Promise.all([page.waitForEvent('domcontentloaded'), page.getByRole('button',{name:'Disconnect',exact:true}).click()]);
  await expect(page.locator('#sign-in')).toBeVisible();
  await expect(page.locator('#account-link')).toHaveCount(0);
  expect((await (await page.request.get('/api/me')).json()).creator).toBeNull();
  expect(await page.evaluate(()=>sessionStorage.getItem('foundry:wallet-choice'))).toBeNull();
  expect(wallet.actions.filter(x=>x.action==='disconnect').map(x=>x.name)).toEqual(['Phantom']);
});

test('switch cancellation and rejection keep the current session, then another wallet signs in', async ({page}) => {
  const wallet = await installWallet(page, undefined, {names:['Backpack','Phantom']});
  await page.goto('/foundry');
  await page.locator('#sign-in').click();
  await picker(page).getByRole('button',{name:'Phantom',exact:true}).click();
  await expect(page.locator('#account-link')).toBeVisible();
  const original = wallet.address;
  await openWalletMenu(page);
  await page.getByRole('button',{name:'Switch wallet',exact:true}).click();
  await page.keyboard.press('Escape');
  await expect(picker(page)).toHaveCount(0);
  expect((await (await page.request.get('/api/me')).json()).creator.wallet).toBe(original);
  expect(await page.evaluate(()=>sessionStorage.getItem('foundry:wallet-choice'))).toBe('standard:Phantom');
  wallet.rejectedSignatures.add('Backpack');
  await openWalletMenu(page);
  await page.getByRole('button',{name:'Switch wallet',exact:true}).click();
  await picker(page).getByRole('button',{name:'Backpack',exact:true}).click();
  await expect(page.locator('.toast').last()).toContainText('rejected the signature');
  expect((await (await page.request.get('/api/me')).json()).creator.wallet).toBe(original);
  expect(await page.evaluate(()=>sessionStorage.getItem('foundry:wallet-choice'))).toBe('standard:Phantom');
  expect(wallet.actions.some(x=>x.action==='disconnect')).toBe(false);
  wallet.rejectedSignatures.clear();
  const next = freshKey();
  wallet.use(next);
  await openWalletMenu(page);
  await page.getByRole('button',{name:'Switch wallet',exact:true}).click();
  await Promise.all([page.waitForEvent('domcontentloaded'), picker(page).getByRole('button',{name:'Backpack',exact:true}).click()]);
  await expect.poll(async () => (await (await page.request.get('/api/me')).json()).creator?.wallet).toBe(next.address);
  await expect(page.locator('#wallet-menu .help')).toHaveText('Backpack');
  expect(await page.evaluate(()=>sessionStorage.getItem('foundry:wallet-choice'))).toBe('standard:Backpack');
  expect(wallet.actions.filter(x=>x.action==='disconnect').map(x=>x.name)).toEqual(['Phantom']);
});

test('disconnect also cleans up a legacy provider', async ({page}) => {
  const wallet = await installWallet(page, undefined, {names:[]});
  await page.goto('/foundry');
  await walletEvent(page,'legacy','Solflare');
  await page.locator('#sign-in').click();
  await expect(page.locator('#account-link')).toBeVisible();
  await openWalletMenu(page);
  await Promise.all([page.waitForEvent('domcontentloaded'), page.getByRole('button',{name:'Disconnect',exact:true}).click()]);
  await expect(page.locator('#sign-in')).toBeVisible();
  expect((await (await page.request.get('/api/me')).json()).creator).toBeNull();
  expect(await page.evaluate(()=>sessionStorage.getItem('foundry:wallet-choice'))).toBeNull();
  expect(wallet.actions.filter(x=>x.action==='disconnect').map(x=>x.name)).toEqual(['Solflare']);
});
