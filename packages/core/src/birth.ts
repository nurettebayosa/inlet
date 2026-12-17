/**
 * Filling in a wallet's birth record for the Smart Account Kit's indexer lookup.
 *
 * On a browser that has never seen a passkey wallet, smart-account-kit 0.11.1 asks the
 * public indexer (Mercury) how the wallet was created and refuses it unless the answer
 * names the creation transaction. On testnet in Dec 2026 Mercury returned Inlet's
 * wallets with `incompleteReasons: ["missing_birth"]`, so a passkey could not open its
 * book on a second browser.
 *
 * Inlet's fee sponsor submits every wallet deployment, so the server can find the
 * deployment in the sponsor's history on Horizon: a CreateContractV2 call from the kit's
 * deployer whose salt is sha256(credential id). Only the claim is filled in here. The kit
 * still fetches that transaction itself and checks the WASM, the constructor and the
 * passkey, so a wrong claim cannot open a wallet: it only fails verification.
 */

export interface Birth {
  txHash: string; // hex
  ledger: number;
  wasmHash: string; // hex
}

/** Mercury's schema-2 lookup response, only the fields this touches. */
export interface LookupResponse {
  schema: number;
  complete: boolean;
  incompleteReasons?: string[];
  count: number;
  contracts: Array<{
    contract_id: string;
    incomplete?: boolean;
    incompleteReasons?: string[];
    birth_wasm_hash?: string | null;
    creation_transaction_hash?: string | null;
    creation_ledger?: number | null;
    derived_address?: boolean;
    [k: string]: unknown;
  }>;
  [k: string]: unknown;
}

/** Lookup-level reasons that a filled-in birth makes moot. Anything else stays incomplete. */
const FIXABLE_TOP = new Set(["reducer_errors"]);

/**
 * Fills the birth of each derived-address candidate that lacks only its birth.
 * `findBirth` returns null when the deployment is not in the sponsor's history.
 * The lookup is marked complete only when every candidate ends up complete.
 */
export async function fillBirths(r: LookupResponse, findBirth: (contractId: string) => Promise<Birth | null>): Promise<LookupResponse> {
  if (r.schema !== 2 || r.complete) return r;
  const contracts = await Promise.all(
    r.contracts.map(async (c) => {
      const onlyBirth = c.incomplete === true && c.derived_address === true && (c.incompleteReasons ?? []).every((x) => x === "missing_birth");
      if (!onlyBirth) return c;
      const b = await findBirth(c.contract_id);
      if (!b) return c;
      const { incompleteReasons: _drop, ...rest } = c;
      return { ...rest, incomplete: false, birth_wasm_hash: b.wasmHash, creation_transaction_hash: b.txHash, creation_ledger: b.ledger };
    }),
  );
  const allDone = contracts.every((c) => c.incomplete === false);
  const topFixable = (r.incompleteReasons ?? []).every((x) => FIXABLE_TOP.has(x));
  if (!allDone || !topFixable) return { ...r, contracts };
  const { incompleteReasons: _drop, ...rest } = r;
  return { ...rest, complete: true, contracts };
}
