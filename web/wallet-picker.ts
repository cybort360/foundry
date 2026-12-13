import {esc} from '../src/core/format.ts';
import {icon} from '../src/core/icons.ts';
import type {WalletChoice} from './wallet.ts';

export class WalletSelectionCancelled extends Error {
  constructor() { super('Wallet selection cancelled'); this.name = 'WalletSelectionCancelled'; }
}
export const isWalletSelectionCancelled = (error: unknown) => error instanceof WalletSelectionCancelled;

/** Ask before contacting a provider. Registration changes update the open list. */
export function chooseWallet(read: () => WalletChoice[], subscribe: (fn: () => void) => () => void): Promise<WalletChoice> {
  return new Promise((resolve, reject) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'wallet-picker';
    dialog.setAttribute('aria-labelledby', 'wallet-picker-title');
    dialog.setAttribute('aria-describedby', 'wallet-picker-description');
    dialog.innerHTML = `<div class="stack"><div class="row between"><h2 id="wallet-picker-title">Choose your wallet</h2><button type="button" class="secondary small" data-close aria-label="Close wallet chooser">${icon('cross')}</button></div><p id="wallet-picker-description" class="muted">Sign a message to sign in. No transaction or fee.</p><div class="wallet-choices" aria-live="polite"></div><p class="help">Wallet missing? Unlock its extension or open this site in your wallet’s browser, then refresh the list.</p><button type="button" class="secondary small" data-refresh>Refresh wallet list</button></div>`;
    document.body.append(dialog);
    let settled = false, fingerprint = '';
    const render = () => {
      const choices = read();
      const next = JSON.stringify(choices.map(w => [w.id, w.name]));
      if (next === fingerprint) return;
      fingerprint = next;
      const focused = dialog.querySelector<HTMLButtonElement>(':focus')?.dataset.wallet;
      dialog.querySelector('.wallet-choices')!.innerHTML = choices.length
        ? choices.map(w => `<button type="button" class="secondary wallet-choice" data-wallet="${esc(w.id)}"><span>${esc(w.name)}</span>${icon('right')}</button>`).join('')
        : '<p class="notice" role="status">No compatible Solana wallet detected. Enable a Solana wallet extension or use a wallet browser.</p>';
      if (focused) Array.from(dialog.querySelectorAll<HTMLButtonElement>('[data-wallet]')).find(b => b.dataset.wallet === focused)?.focus();
    };
    const off = subscribe(render);
    // Legacy injected providers have no registration event.
    const timer = window.setInterval(render, 750);
    const cleanup = () => { off(); clearInterval(timer); dialog.remove(); };
    dialog.addEventListener('close', () => { cleanup(); if (!settled) { settled = true; reject(new WalletSelectionCancelled()); } }, {once: true});
    dialog.querySelector('[data-close]')!.addEventListener('click', () => dialog.close());
    dialog.querySelector('[data-refresh]')!.addEventListener('click', render);
    dialog.querySelector('.wallet-choices')!.addEventListener('click', event => {
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-wallet]');
      if (!button) return;
      const choice = read().find(w => w.id === button.dataset.wallet);
      if (!choice) { render(); return; }
      settled = true; dialog.close(); resolve(choice);
    });
    render();
    dialog.showModal();
  });
}
