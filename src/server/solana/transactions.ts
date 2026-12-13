// Unsigned transactions built with Solana Kit (@solana/kit) and the official program clients.
// FOUNDRY builds the exact transaction it later verifies, encodes it without signatures and hands
// it to the user's wallet, which shows it, signs it and sends it. The server never signs: the fee
// payer is a no-op signer placeholder, and no key material exists on the server.
import {address, appendTransactionMessageInstructions, compileTransaction, createNoopSigner, createTransactionMessage, getBase64EncodedWireTransaction, pipe,
  setTransactionMessageFeePayerSigner, setTransactionMessageLifetimeUsingBlockhash, type Blockhash, type Instruction} from '@solana/kit';
import {getAddMemoInstruction} from '@solana-program/memo';
import {getTransferSolInstruction} from '@solana-program/system';
import {PROGRAMS} from '../../core/solana/network.ts';

// The client library defaults to a newer, upgradeable memo program. FOUNDRY pins SPL Memo v2,
// which is immutable (owned by the non-upgradeable BPF loader) on every cluster, so a recorded
// attestation can never be reinterpreted by a later program upgrade.
const MEMO = {programAddress: address(PROGRAMS.memo)};

export interface Lifetime { blockhash: string; lastValidBlockHeight: number }

function build(payer: string, lifetime: Lifetime, instructions: (signer: ReturnType<typeof createNoopSigner>) => Instruction[]): string {
  const signer = createNoopSigner(address(payer));
  const message = pipe(
    createTransactionMessage({version: 0}),
    m => setTransactionMessageFeePayerSigner(signer, m),
    m => setTransactionMessageLifetimeUsingBlockhash({blockhash: lifetime.blockhash as Blockhash, lastValidBlockHeight: BigInt(lifetime.lastValidBlockHeight)}, m),
    m => appendTransactionMessageInstructions(instructions(signer), m),
  );
  return getBase64EncodedWireTransaction(compileTransaction(message));
}

/** A single SPL Memo instruction signed by the creator's wallet (the signer proves authorship). */
export const memoTransaction = (wallet: string, memo: string, lifetime: Lifetime) =>
  build(wallet, lifetime, signer => [getAddMemoInstruction({memo, signers: [signer]}, MEMO)]);

/** Two System Program transfers (creator share, platform share) and a memo naming the payment intent. */
export function paymentTransaction(p: {payer: string; transfers: {to: string; lamports: number}[]; memo: string}, lifetime: Lifetime): string {
  return build(p.payer, lifetime, signer => [
    ...p.transfers.filter(t => t.lamports > 0).map(t => getTransferSolInstruction({source: signer, destination: address(t.to), amount: BigInt(t.lamports)})),
    getAddMemoInstruction({memo: p.memo}, MEMO),
  ]);
}
