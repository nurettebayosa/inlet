import { Keypair, type Transaction, type xdr } from "@stellar/stellar-sdk";

/** True if `needle` occurs anywhere in `hay`. */
function contains(hay: Uint8Array, needle: Uint8Array): boolean {
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

/**
 * Why a fee sponsor must not submit these authorization entries, or null if
 * it may.
 *
 * The sponsor is the transaction's source, so its envelope signature also
 * authorizes every entry with source-account credentials, and an entry whose
 * credentials name the sponsor (as the address, a delegate or a muxed form)
 * would spend the sponsor's own funds. Either would let a caller make the
 * sponsor pay, for example as the payer of an invoice. Run this on the entries
 * the client sent and again on the assembled transaction, because assembly
 * fills in simulated entries when the client sent none.
 */
export function sponsorAuthRefusal(entries: readonly xdr.SorobanAuthorizationEntry[], sponsor: string): string | null {
  const key = Keypair.fromPublicKey(sponsor).rawPublicKey();
  for (const entry of entries) {
    const credentials = entry.credentials;
    if (credentials.type === "sorobanCredentialsSourceAccount") {
      return "The relayer does not sign for calls: every authorization must come signed by the wallet.";
    }
    if (contains((credentials as unknown as { toXDR(f: "raw"): Uint8Array }).toXDR("raw"), key)) {
      return "The relayer's own account cannot be a party to the call.";
    }
  }
  return null;
}

/** The authorization entries of every invokeHostFunction operation in a transaction. */
export function authEntriesOf(tx: Transaction): xdr.SorobanAuthorizationEntry[] {
  return tx.operations.flatMap((op) => (op.type === "invokeHostFunction" ? (op.auth ?? []) : []));
}
