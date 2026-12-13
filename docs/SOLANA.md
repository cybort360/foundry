# Solana integration (v0.8)

FOUNDRY uses Solana in two separate roles:

1. **A source of financial data.** Creators can use public, read-only mainnet data as a data source in Market Objects, the Explorer and the visual builder.
2. **An optional infrastructure layer** for creator identity, publication provenance and creator payments. Payments run on **devnet only**.

Everything in role 2 is optional. You can discover and use applications without a wallet.

## Networks

| Network | Chain id | Genesis hash | Used for |
|---|---|---|---|
| mainnet-beta | `solana:mainnet` | `5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d` | Read-only data sources and the inspector. Sign-in messages name `Chain ID: mainnet`; they are signed off-chain and never sent. |
| devnet | `solana:devnet` | `EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG` | Provenance attestations, payments, and the devnet inspector. |

- **Genesis check.** Before the server trusts an RPC endpoint, it compares the endpoint's `getGenesisHash` with the table above. The result is cached. A mismatch fails with `502 wrong_network`, and no further calls are made.
- **Read-only RPC client.** The server's client (`src/server/providers/solana-rpc.ts`) only calls methods on a read allowlist. `sendTransaction`, `simulateTransaction` and `requestAirdrop` are refused, and a test checks this.
- **Who sends transactions.** Only the user's wallet sends transactions, through Wallet Standard `solana:signAndSendTransaction`.
- **No mainnet payments.** There is no mainnet monetization path. `MARKETPLACE_MODE=mainnet` is rejected at startup.

## SDKs used

| Package | Used for |
|---|---|
| `@solana/kit` | Building unsigned transactions; the fee payer is a no-op signer and the wallet signs. |
| `@solana-program/system` | Transfer instructions. |
| `@solana-program/memo` | Memo instructions. |
| `@wallet-standard/app` | Browser wallet discovery. |
| `@solana/wallet-standard-features` | Wallet feature definitions. |
| `@solana/wallet-standard-chains` | Solana chain identifiers. |
| `@solana/wallet-standard-util` | Sign In With Solana message text, building and parsing. |
| `node:crypto` | ed25519 signature verification on the server. |

### Memo program

FOUNDRY pins SPL Memo v2, `MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`, both when building and when verifying transactions:

- It is owned by the non-upgradeable `BPFLoader2`.
- The `@solana-program/memo` default (`Memo4c2p…`) is an upgradeable deployment, so FOUNDRY does not use it.
- No custom program is deployed.

## On-chain data sources

| Catalog id | RPC methods | Output |
|---|---|---|
| `solana.tokens` | `getMultipleAccounts` (jsonParsed) | Mint, symbol (for known mints), decimals, supply, mint and freeze authority, token program, `verified` |
| `solana.largest_accounts` | `getTokenLargestAccounts`, `getTokenSupply` | The 20 largest **token accounts** of a mint, with their share of supply |
| `solana.account` | `getAccountInfo` | Owner program, lamports, executable flag, decoded kind |
| `solana.signatures` | `getSignaturesForAddress` (up to 25) | Recent transaction signatures, slot, time, error, memo |
| `solana.wallet_tokens` | `getBalance`, `getTokenAccountsByOwner` (Token and Token-2022) | SOL and token balances of one address |

`solana.tokens` defaults to seven well-known mints: wSOL, USDC, USDT, BONK, JUP, WIF and PYTH. Each was checked on mainnet when it was added.

A mint is **verified** when all of the following hold:

- The account exists.
- It is owned by the Token or Token-2022 program.
- It parses as `type: mint`.
- It is initialized.

### Builder nodes

The visual builder has five Solana nodes:

- `data.solana_tokens`
- `data.solana_holders`
- `data.solana_account`
- `data.solana_activity`
- `data.wallet_holdings`

`data.wallet_holdings` reads the **viewer's own** wallet, but only under these conditions:

1. The application declares `permissions.wallet: 'address'`.
2. The viewer clicks **Share wallet address** on the application page.

Without that consent, the node reports that it is unavailable, and no request is made. Sharing gives the application the public address only; it never gets signing capability.

### Links and inspection

- Explorer tables and application tables link genuine on-chain ids to a block explorer. Synthetic fixture rows are never linked.
- `/foundry/solana` and `GET /api/solana/inspect/:id?network=` decode an address or transaction from public data:
  - for an address: its kind, owner and mint data;
  - for a transaction: its signers, SOL transfers, memos and any FOUNDRY attestation.

## Wallet identity

### Sign-in

1. `POST /api/auth/challenge` issues a single-use nonce and a [Sign In With Solana](https://github.com/phantom/sign-in-with-solana) message:
   - The message names the domain, URI, `Chain ID: mainnet`, the nonce, and issued-at and expiration times.
   - The challenge expires after 5 minutes.
2. The browser asks the wallet to sign:
   - It uses `solana:signIn` when the wallet supports it, and the wallet returns the exact message it signed.
   - Otherwise it uses `solana:signMessage` on the server's message text.
3. The server checks the signature:
   - It consumes the challenge atomically (`DELETE … RETURNING`) **before** checking anything, so every attempt burns the nonce, whether it succeeds or not.
   - It verifies the ed25519 signature locally.
   - If the wallet returned a message, the server parses it and checks it field by field against the challenge: domain, address, chain, nonce and times. A message for the wrong network is rejected as "Wrong network".

Only the account's primary wallet confers administrator status.

### Linking wallets

A signed-in user can link up to 5 additional wallets:

- The link challenge has purpose `link` and is bound to the account that requested it.
- The message to sign names that account.
- It must be signed by the **new** wallet.

The following are rejected:

- A challenge issued for one account, used by another.
- A sign-in challenge used to link a wallet.
- A wallet that already belongs to another account (primary or linked).

PostgreSQL triggers enforce the last rule again, so a race between two requests cannot attach one wallet to two accounts. Once linked, a wallet signs in to the same account.

## Publication provenance

Publishing creates an immutable version whose `contentHash` is computed as follows:

1. Serialize the specification as canonical JSON:
   - object keys sorted in UTF-16 code-unit order;
   - `undefined` members dropped;
   - arrays kept in order;
   - no whitespace;
   - strings and numbers written by `JSON.stringify`.
2. Encode as UTF-8 and hash with SHA-256.

The owner can then record an **attestation** on devnet:

1. `POST /api/publications/:id/onchain-attestation/prepare` returns an unsigned transaction. It contains one memo instruction, signed by the creator's wallet, which is also the fee payer:

   ```
   foundry:attest:v1 pub=<publication id> hash=sha256:<hex> app=<slug>@<version>|- creator=<wallet>
   ```

2. The wallet signs and sends the transaction to devnet. The browser shows the exact memo first.
3. `POST /api/publications/:id/onchain-attestation {signature}` records it. The server re-reads the transaction from devnet and checks:
   - the network;
   - that the transaction succeeded;
   - the memo format;
   - the publication;
   - the hash (recomputed from the stored specification);
   - the version;
   - that the creator wallet signed;
   - that the wallet belongs to the creator.

   Recording is idempotent for the same signature. A different signature returns `409`. A failed check returns `422`, with each failed check listed.

`GET /provenance` and `POST /provenance/verify` repeat these checks at any time against live devnet.

### Independent verification

`scripts/verify-attestation.ts` imports no FOUNDRY code and does not use FOUNDRY's database:

```bash
node scripts/verify-attestation.ts --spec https://HOST/api/publications/ID --signature SIG
```

It does the following:

1. Re-implements the canonical JSON and recomputes the hash.
2. Checks the RPC endpoint's genesis hash.
3. Reads the transaction.
4. Compares the publication id and hash in the memo.
5. Checks that the wallet named in the memo signed the transaction.

It cannot know which FOUNDRY account owns that wallet, so it prints the wallet for you to compare.

### What an attestation does and does not prove

An attestation proves only one thing: a specific wallet recorded a specific specification hash on devnet at a specific time.

It does **not** prove:

- that market data is accurate;
- that the application's calculations are correct;
- that the application is safe.

The UI and the API show this disclaimer wherever an attestation appears.

What goes on chain is limited to these items:

- the publication id;
- the specification hash;
- the application slug and version;
- the creator wallet.

No market data, and no CoinGecko or other provider dataset, is written on chain. Specifications themselves hold configuration only, never fetched data.

## Devnet payments (`MARKETPLACE_MODE=devnet`)

Purchases of premium listings and tips are plain System Program transfers with a reference memo. A transaction contains three instructions:

1. A transfer from the payer to the creator's primary wallet.
2. A transfer from the payer to `PLATFORM_TREASURY_WALLET` (the platform fee: 15% of purchases, 5% of tips).
3. A memo: `foundry:pay:v1 intent=<id>`.

### Payment flow

1. `POST /api/payments/intents` creates the intent:
   - It accepts a `kind` (`purchase` or `tip`), a `payer` (which must be one of the actor's own wallets) and an optional `idempotencyKey`.
   - The server sets the recipients and the amounts. An open purchase intent for the same listing is reused.
   - Intents expire after 10 minutes.
2. The browser shows a **transaction preview**, which the user must accept before the wallet is asked to sign. It lists:
   - the payer;
   - each recipient and amount;
   - the platform fee and its percentage;
   - the estimated network fee;
   - the network (`solana:devnet`);
   - the reference.
3. `POST /:id/transaction` builds the unsigned transaction with a fresh blockhash, and the wallet signs and sends it.
4. `POST /:id/confirm {signature}` verifies the transaction on devnet. The server checks:
   - the payer signed;
   - the reference memo matches;
   - the exact creator transfer is present;
   - the exact platform transfer is present;
   - there are no other SOL transfers from the payer;
   - the transaction succeeded.

   Only when every check passes does the server, in one database transaction, mark the intent `confirmed` and write the payment record that grants the entitlement.

### Edge cases

| Case | Result |
|---|---|
| Wallet rejects the request, or the user cancels the preview | The intent is cancelled; nothing is charged. |
| Transaction not found yet | `409`; the browser retries. |
| Wrong recipient, underpayment, failed transaction, other payer | `422`; the intent stays `pending`. |
| Same signature confirmed twice | Idempotent: same result, no second record. |
| Signature reused for another intent | `409`. |

### Reconciliation

Reconciliation recovers payments whose confirmation never reached the server. It runs per intent (`POST /:id/reconcile`) or for all intents (`POST /api/admin/payments/reconcile`, admin only). It searches the treasury's devnet history for the reference memo:

- A valid payment is confirmed, even if the intent was cancelled or expired after the funds moved; a note records this.
- A stale intent with no payment is marked `expired`.

### Limits on payments

- The server never holds keys, never requests seed phrases, and never signs.
- Creator applications cannot construct or trigger transactions. The application runtime is read-only with respect to user assets. Any future transactional capability would need a separately reviewed permission system.

## Verification assumptions

- The configured devnet and mainnet RPC endpoints return truthful data. The genesis check confirms the network, not the honesty of the node. For stronger assurance, verify independently with the CLI against an RPC endpoint you trust.
- Confirmation uses `confirmed` commitment. On devnet, a confirmed block could in principle be rolled back. FOUNDRY accepts this because no real value is at stake.
- Wallet signatures are standard ed25519 over the exact message bytes.

## Known limitations

- **Devnet only.** Payments and attestations are devnet-only. Devnet SOL has no value, and devnet history can be pruned or reset, so old attestations may become unverifiable.
- **Mainnet monetization** is disabled until security and legal review is complete.
- **No token metadata.** Token names and symbols come from a built-in list of known mints; Metaplex metadata is not read. Unknown mints show no symbol.
- **Largest accounts are token accounts**, not owners. One owner can control several of them, and some are program-owned pools.
- **Rate limits.** The public RPC endpoints are rate-limited. Production use should set `SOLANA_RPC_URL` and `SOLANA_DEVNET_RPC_URL` to dedicated endpoints.
- **No historical data.** Solana data sources have no historical mode; they read current state only.
- **Reconciliation is not scheduled.** It runs only on demand (per intent, or by an admin). It only finds payments that reached the treasury address.
- **Tests use simulated clusters.** The automated tests (Node and Playwright) run against simulated clusters (`tests/solana-fake.ts`, `e2e/fake-rpc.ts`). These are real ed25519-signed transactions built by Kit, but they are not real devnet transactions. Real devnet sending was not exercised, because it needs a funded wallet held by the user.
- **Live read-only data was checked against real mainnet** through the public RPC on 2026-12-10.
