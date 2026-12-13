// Simulated Solana mainnet and devnet JSON-RPC endpoints for browser tests (same simulator as the
// server tests). POST /devnet/_submit {transaction, signature} plays the role of a wallet sending
// a signed transaction: the cluster verifies the ed25519 signature before recording it.
import http from 'node:http';
import {base58Decode} from '../src/core/solana/base58.ts';
import {PROGRAMS} from '../src/core/solana/network.ts';
import {createFakeCluster} from '../tests/solana-fake.ts';

const clusters = {mainnet: createFakeCluster('mainnet'), devnet: createFakeCluster('devnet')};
// Genuine mainnet mint state for the e2e data source (USDC, as read from mainnet on 2026-12-10).
clusters.mainnet.accounts.set('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', {owner: PROGRAMS.token, lamports: 388_258_064, executable: false, space: 82,
  data: {program: 'spl-token', parsed: {type: 'mint', info: {decimals: 6, supply: '9000000000000000', mintAuthority: 'BJE5MMbqXjVwjAF7oxwPYXnTXDyspzZyt4vwenNw5ruG', freezeAuthority: '7dGbd2QZcCKcTndnHcTL8q7SMVXAkp688NTQYwrRCrar', isInitialized: true}}}});

const read = (req: http.IncomingMessage) => new Promise<string>(r => { let b = ''; req.on('data', c => b += c); req.on('end', () => r(b)); });
http.createServer(async (req, res) => {
  const [, net, action] = (req.url ?? '').split('/') as [string, keyof typeof clusters, string | undefined];
  const cluster = clusters[net];
  if (!cluster || req.method !== 'POST') { res.writeHead(404).end(); return; }
  const body = await read(req);
  try {
    if (action === '_submit') {
      const {transaction, signature} = JSON.parse(body) as {transaction: string; signature: string};
      res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({signature: cluster.submitSigned(transaction, base58Decode(signature)!)}));
      return;
    }
    const r = await cluster.fetcher('', {method: 'POST', headers: {}, body, signal: AbortSignal.timeout(1000)});
    res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify(await r.json()));
  } catch (e) { res.writeHead(400, {'content-type': 'application/json'}).end(JSON.stringify({error: (e as Error).message})); }
}).listen(Number(process.env.RPC_PORT ?? 3197), '127.0.0.1');
