import {test as base, expect, type Page} from '@playwright/test';
import {generateKeyPairSync, sign, type KeyObject} from 'node:crypto';
import {base58Decode, base58Encode} from '../src/core/solana/base58.ts';
import {createSignInMessageText} from '@solana/wallet-standard-util';
import {getBase64Encoder, getTransactionDecoder} from '@solana/kit';

type Key = {address: string; privateKey: KeyObject};
const freshKey = (): Key => {
  const {publicKey, privateKey} = generateKeyPairSync('ed25519');
  return {address: base58Encode(Buffer.from(publicKey.export({format: 'jwk'}).x!, 'base64url')), privateKey};
};
export const RPC_URL = `http://127.0.0.1:${process.env.E2E_RPC_PORT ?? 3197}`;

/**
 * Registers a Wallet Standard wallet (the `wallet-standard:register-wallet` / `app-ready` events)
 * backed by real ed25519 keys held in the test process. It implements standard:connect,
 * solana:signIn (building the SIWS text with the official util), solana:signMessage and
 * solana:signAndSendTransaction (signing the server-built bytes and sending them to the simulated
 * devnet). `use(key)` switches the active account, `rejectSends` models a user who declines.
 */
export async function installWallet(page: Page, key?: Key, options: {names?: string[]; messageOnly?: string[]} = {}) {
  let active = key ?? freshKey();
  const signed: string[] = [], sent: string[] = [], actions: {name: string; action: string}[] = [];
  const rejectedWallets = new Set<string>(), rejectedSignatures = new Set<string>();
  await page.exposeFunction('__fwWalletAction', (name: string, action: string) => { actions.push({name, action}); if (action === 'connect' && rejectedWallets.has(name)) throw new Error('User rejected the connection.'); if (action.startsWith('sign') && rejectedSignatures.has(name)) throw new Error('User rejected the signature.'); });
  const state = {rejectSends: false, address: active.address};
  const signBytes = (b: Uint8Array) => Array.from(sign(null, b, active.privateKey));
  await page.exposeFunction('__fwAccount', () => ({address: active.address, publicKey: Array.from(base58Decode(active.address)!)}));
  await page.exposeFunction('__fwSignMessage', (bytes: number[]) => { const m = Buffer.from(bytes); signed.push(m.toString('utf8')); return signBytes(m); });
  await page.exposeFunction('__fwSignIn', (input: Record<string, string>) => {
    const text = createSignInMessageText({...input, address: active.address, domain: input.domain!} as Parameters<typeof createSignInMessageText>[0]);
    signed.push(text);
    return {message: Array.from(Buffer.from(text, 'utf8')), signature: signBytes(Buffer.from(text, 'utf8'))};
  });
  await page.exposeFunction('__fwSend', async (base64: string, chain: string) => {
    if (state.rejectSends) throw new Error('User rejected the request.');
    if (chain !== 'solana:devnet') throw new Error(`unexpected chain ${chain}`);
    const tx = getTransactionDecoder().decode(getBase64Encoder().encode(base64));
    const signature = base58Encode(new Uint8Array(signBytes(new Uint8Array(tx.messageBytes))));
    const r = await fetch(`${RPC_URL}/devnet/_submit`, {method: 'POST', body: JSON.stringify({transaction: base64, signature})});
    const j = await r.json() as {signature?: string; error?: string};
    if (!j.signature) throw new Error(j.error ?? 'send failed');
    sent.push(j.signature);
    return Array.from(base58Decode(j.signature)!);
  });
  await page.addInitScript(({names, messageOnly}) => {
    type W = Window & {__fwWalletAction(n: string, a: string): Promise<void>; __fwAccount(): Promise<{address: string; publicKey: number[]}>; __fwSignMessage(b: number[]): Promise<number[]>; __fwSignIn(i: object): Promise<{message: number[]; signature: number[]}>; __fwSend(t: string, c: string): Promise<number[]>};
    const w = window as unknown as W;
    const chains = ['solana:mainnet', 'solana:devnet'] as const;
    const account = async () => { const a = await w.__fwAccount(); return {address: a.address, publicKey: new Uint8Array(a.publicKey), chains, features: ['solana:signIn', 'solana:signMessage', 'solana:signAndSendTransaction'], label: 'Test'}; };
    const makeWallet = (name: string) => {
      let accounts: unknown[] = [];
      const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
      const wallet = {
        version: '1.0.0', name, icon: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=', chains,
        get accounts() { return accounts; },
        features: {
          'standard:connect': {version: '1.0.0', connect: async () => { await w.__fwWalletAction(name, 'connect'); accounts = [await account()]; return {accounts}; }},
          'standard:disconnect': {version: '1.0.0', disconnect: async () => { await w.__fwWalletAction(name, 'disconnect'); accounts = []; }},
          'standard:events': {version: '1.0.0', on: () => () => {}},
          'solana:signIn': {version: '1.0.0', signIn: async (...inputs: object[]) => Promise.all(inputs.map(async i => { await w.__fwWalletAction(name, 'signIn'); const a = await account(); const r = await w.__fwSignIn(i); return {account: a, signedMessage: new Uint8Array(r.message), signature: new Uint8Array(r.signature)}; }))},
          'solana:signMessage': {version: '1.0.0', signMessage: async (...inputs: {message: Uint8Array}[]) => Promise.all(inputs.map(async i => { await w.__fwWalletAction(name, 'signMessage'); return {signedMessage: i.message, signature: new Uint8Array(await w.__fwSignMessage(Array.from(i.message)))}; }))},
          'solana:signAndSendTransaction': {version: '1.0.0', supportedTransactionVersions: ['legacy', 0], signAndSendTransaction: async (...inputs: {transaction: Uint8Array; chain: string}[]) => Promise.all(inputs.map(async i => { await w.__fwWalletAction(name, 'send'); return {signature: new Uint8Array(await w.__fwSend(b64(i.transaction), i.chain))}; }))},
        },
      };
      if (messageOnly.includes(name)) Reflect.deleteProperty(wallet.features, 'solana:signIn');
      return wallet;
    };
    type Registry = {register(wallet: unknown): (() => void) | void};
    const registries = new Set<Registry>();
    const removers = new Map<string, (() => void)[]>();
    const disabled = new Set<string>();
    const addTo = (api: Registry, name: string) => {
      const off = api.register(makeWallet(name));
      if (off) removers.set(name, [...(removers.get(name) ?? []), off]);
    };
    const add = (name: string) => { disabled.delete(name); for (const api of registries) addTo(api, name); };
    const register = (api: Registry) => { if (registries.has(api)) return; registries.add(api); for (const name of names) if (!disabled.has(name)) addTo(api, name); };
    Object.assign(window, {__walletHarness: {
      register: add,
      unregister: (name: string) => { disabled.add(name); for (const off of removers.get(name) ?? []) off(); removers.delete(name); },
      legacy: (name: string) => {
        const provider = {publicKey: null as {toString(): string} | null, isPhantom: name === 'Phantom', isBackpack: name === 'Backpack', isSolflare: name === 'Solflare',
          connect: async () => { await w.__fwWalletAction(name, 'connect'); const {address} = await w.__fwAccount(); provider.publicKey = {toString: () => address}; return name === 'Solflare' ? undefined : {publicKey: provider.publicKey}; },
          disconnect: async () => { await w.__fwWalletAction(name, 'disconnect'); provider.publicKey = null; },
          signMessage: async (bytes: Uint8Array) => { await w.__fwWalletAction(name, 'signMessage'); return {signature: new Uint8Array(await w.__fwSignMessage(Array.from(bytes)))}; },
        };
        Object.assign(window, name === 'Phantom' ? {phantom: {solana: provider}} : name === 'Backpack' ? {backpack: provider} : {solflare: provider});
      },
    }});
    window.addEventListener('wallet-standard:app-ready', e => register((e as CustomEvent).detail));
    window.dispatchEvent(new CustomEvent('wallet-standard:register-wallet', {detail: register}));
  }, {names: options.names ?? ['FOUNDRY Test Wallet'], messageOnly: options.messageOnly ?? []});
  return {
    get address() { return active.address; }, signed, sent, state, actions, rejectedWallets, rejectedSignatures,
    /** Switches the wallet's active account (like choosing another account in the extension). */
    use(k: Key) { active = k; state.address = k.address; },
  };
}
export {freshKey};

/** Signs `page` in with a fresh wallet (a new creator account) and returns the wallet. */
export async function signIn(page: Page, key?: {address: string; privateKey: KeyObject}) {
  const wallet = await installWallet(page, key);
  await page.goto('/foundry');
  await page.getByRole('button', {name: 'Sign in with Solana'}).click();
  await expect(page.locator('#account-link')).toBeVisible();
  return wallet;
}

/** Publishes the open Studio project through the signed-in account; returns the stable app URL. */
export async function publishApp(page: Page): Promise<string> {
  await page.getByRole('button', {name: 'Publish…'}).click();
  await expect(page.locator('#publish-checklist')).toContainText('Server validation passed');
  await page.getByRole('button', {name: 'Publish immutable version'}).click();
  const link = page.getByRole('link', {name: 'Open public page'});
  await expect(link).toBeVisible();
  const href = (await link.getAttribute('href'))!;
  expect(href).toMatch(/^\/foundry\/a\/[a-z0-9-]{3,64}$/);
  return href;
}

/** Fails the test on any uncaught page error or console error not explicitly expected. */
export const test = base.extend<{consoleErrors: string[]}>({
  consoleErrors: [async ({page}, use) => {
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(`pageerror: ${e.message}`));
    page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
    await use(errors);
    // Expected HTTP errors (e.g. 502 for live mode without a key) are logged by the browser as
    // "Failed to load resource"; everything else is a real failure.
    // WebKit reports a same-origin request it cancelled because the test navigated away as
    // "... due to access control checks". FOUNDRY only calls its own /api/, so a real CORS failure is
    // impossible there; anything else, including that message for another URL, still fails.
    const cancelledByNavigation = (e: string) => /^pageerror: .*\/127\.0\.0\.1:\d+\/api\/\S* due to access control checks\.$/.test(e);
    expect(errors.filter(e => !/Failed to load resource: the server responded with a status of (4|5)\d\d/.test(e) && !cancelledByNavigation(e))).toEqual([]);
  }, {auto: true}],
});
export {expect};

export async function noHorizontalOverflow(page: Page) {
  const {scroll, width, wide} = await page.evaluate(() => ({scroll: document.documentElement.scrollWidth, width: window.innerWidth,
    wide: [...document.querySelectorAll('body *')].filter(e => e.getBoundingClientRect().right > window.innerWidth + 1 && !e.closest('.react-flow__viewport, .tablewrap')).slice(0, 3).map(e => `${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ''}.${String(e.getAttribute('class') ?? '').split(' ')[0]}`)}));
  expect(scroll, `${page.url()} must not scroll horizontally (widest: ${wide.join(', ')})`).toBeLessThanOrEqual(width);
}

/**
 * A dependency-free accessibility pass over the rendered page: form controls without an accessible
 * name, buttons and links without text, and visible text whose contrast against its effective
 * background falls below WCAG AA (4.5:1, or 3:1 for large text). Returns readable findings.
 */
export async function a11yFindings(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const vis = (e: Element) => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
    const id = (e: Element) => `${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ''}${e.className && typeof e.className === 'string' ? `.${e.className.split(' ')[0] ?? ''}` : ''}`;
    const named = (e: HTMLElement) => !!(e.getAttribute('aria-label') || e.getAttribute('aria-labelledby') || e.getAttribute('title') || (e as HTMLInputElement).labels?.length || e.closest('label'));
    for (const e of document.querySelectorAll<HTMLElement>('input:not([type=hidden]), select, textarea')) if (vis(e) && !named(e)) out.push(`unlabelled control ${id(e)}`);
    for (const e of document.querySelectorAll<HTMLElement>('button, a[href]')) if (vis(e) && !(e.textContent ?? '').trim() && !e.getAttribute('aria-label') && !e.getAttribute('title') && !e.querySelector('img[alt]')) out.push(`unnamed ${id(e)}`);
    const parse = (c: string) => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null; const [r = 0, g = 0, b = 0, a = 1] = (m[1] ?? '').split(/[ ,/]+/).filter(Boolean).map(Number); return {r, g, b, a}; };
    const lum = ({r, g, b}: {r: number; g: number; b: number}) => { const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
    const bgOf = (e: Element | null): {r: number; g: number; b: number} => { for (; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c && c.a > 0.9) return c; } return {r: 255, g: 255, b: 255}; };
    const seen = new Set<string>();
    for (const e of document.querySelectorAll<HTMLElement>('body *')) {
      if (e.closest('svg, .react-flow, [aria-hidden=true], .sr-only') || !vis(e)) continue;
      const own = [...e.childNodes].some(n => n.nodeType === 3 && (n.textContent ?? '').trim());
      if (!own) continue;
      const cs = getComputedStyle(e), fg = parse(cs.color); if (!fg) continue;
      if ((e as HTMLButtonElement).disabled || e.closest('[disabled], [aria-disabled=true]')) continue;
      const bg = bgOf(e);
      const mix = {r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a)};
      const hi = Math.max(lum(mix), lum(bg)), lo = Math.min(lum(mix), lum(bg));
      const ratio = (hi + 0.05) / (lo + 0.05);
      const size = parseFloat(cs.fontSize), large = size >= 24 || (size >= 18.66 && Number(cs.fontWeight) >= 700);
      if (ratio < (large ? 3 : 4.5)) { const k = `${id(e)} ${ratio.toFixed(2)}`; if (!seen.has(k)) { seen.add(k); out.push(`contrast ${ratio.toFixed(2)} ${id(e)} "${(e.textContent ?? '').trim().slice(0, 30)}"`); } }
    }
    return out.slice(0, 25);
  });
}
