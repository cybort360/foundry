// v0.2 compatibility module. Implementation: src/server/providers/*.ts
export {coinIds, demoSnapshot} from './server/providers/fixtures.ts';
export {mapCoins, mapPools} from './server/providers/coingecko/normalize.ts';
export {makeGateway} from './server/providers/gateway.ts';
