// Independent verification of a FOUNDRY publication attestation. Needs only Node and public data:
//
//   node scripts/verify-attestation.ts --spec https://HOST/api/publications/ID --signature SIG
//   node scripts/verify-attestation.ts --spec ./spec.json --publication ID --signature SIG [--rpc URL]
//
// It re-implements FOUNDRY's canonical JSON here on purpose (no FOUNDRY code is imported), hashes the
// specification, reads the transaction straight from a Solana devnet RPC endpoint (checking that
// endpoint's genesis hash), and compares the memo. FOUNDRY's database is not consulted, so this
// cannot check that the signing wallet belongs to the creator's account: it reports the signer for
// you to compare with the creator's published wallet.
//
// What a passing result means: the named wallet recorded this exact specification hash on devnet.
// It says nothing about the accuracy of any market data or the correctness of the app's calculations.
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {parseArgs} from 'node:util';

const DEVNET_GENESIS = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
const MEMO_PROGRAM = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';

function canonical(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  const entries = Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return `{${entries.map(([k, x]) => `${JSON.stringify(k)}:${canonical(x)}`).join(',')}}`;
}

async function rpc<T>(url: string, method: string, params: unknown[]): Promise<T> {
  const r = await fetch(url, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params})});
  const j = await r.json() as {result?: T; error?: {message: string}};
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result as T;
}

const {values: a} = parseArgs({options: {spec: {type: 'string'}, publication: {type: 'string'}, signature: {type: 'string'}, rpc: {type: 'string', default: 'https://api.devnet.solana.com'}}});
if (!a.spec || !a.signature) { console.error('usage: --spec <file|url> --signature <tx> [--publication <id>] [--rpc <devnet url>]'); process.exit(2); }

const doc = JSON.parse(/^https?:\/\//.test(a.spec) ? await (await fetch(a.spec)).text() : await readFile(a.spec, 'utf8')) as {id?: string; spec?: unknown; contentHash?: string};
const spec = doc.spec ?? doc, publication = a.publication ?? doc.id;
const hash = `sha256:${createHash('sha256').update(canonical(spec), 'utf8').digest('hex')}`;
const checks: [string, boolean, string][] = [];
if (doc.contentHash) checks.push(['Hash published by FOUNDRY', doc.contentHash === hash, `recomputed ${hash}`]);

const genesis = await rpc<string>(a.rpc!, 'getGenesisHash', []).catch((e: Error) => { console.error(`Cannot reach ${a.rpc}: ${(e.cause as Error)?.message ?? e.message}`); process.exit(3); });
checks.push(['Network is devnet', genesis === DEVNET_GENESIS, `genesis ${genesis}`]);
const tx = genesis === DEVNET_GENESIS ? await rpc<{slot: number; meta: {err: unknown}; transaction: {message: {accountKeys: {pubkey: string; signer: boolean}[]; instructions: {programId: string; parsed?: unknown}[]}}} | null>(a.rpc!, 'getTransaction', [a.signature, {encoding: 'jsonParsed', commitment: 'confirmed', maxSupportedTransactionVersion: 0}]) : null;
if (!tx) checks.push(['Transaction found', false, a.signature]);
else {
  checks.push(['Transaction succeeded', !tx.meta.err, `slot ${tx.slot}`]);
  const memos = tx.transaction.message.instructions.filter(i => i.programId === MEMO_PROGRAM && typeof i.parsed === 'string').map(i => i.parsed as string);
  const m = memos.map(x => /^foundry:attest:v1 pub=(\S+) hash=(\S+) app=(\S+) creator=(\S+)$/.exec(x)).find(Boolean);
  checks.push(['FOUNDRY attestation memo', !!m, memos.join(' | ') || 'no memo']);
  if (m) {
    if (publication) checks.push(['Publication id', m[1] === publication, `memo names ${m[1]}`]);
    checks.push(['Specification hash', m[2] === hash, `memo ${m[2]}`]);
    const signers = tx.transaction.message.accountKeys.filter(k => k.signer).map(k => k.pubkey);
    checks.push(['Signed by the named wallet', signers.includes(m[4]!), `creator ${m[4]} (application ${m[3]})`]);
  }
}
for (const [name, ok, detail] of checks) console.log(`${ok ? '✓' : '✗'} ${name} — ${detail}`);
const valid = checks.every(c => c[1]);
console.log(valid ? '\nVALID: the wallet above recorded this exact specification hash on Solana devnet. This does not prove data accuracy or calculation correctness.' : '\nNOT VALID');
process.exit(valid ? 0 : 1);
