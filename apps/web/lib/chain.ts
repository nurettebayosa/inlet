import {
  Account,
  Keypair,
  TransactionBuilder,
  rpc,
  scValToNative,
  xdr,
  Address,
  Asset,
  Operation,
} from "@stellar/stellar-sdk";
import { parseTransfer, parseVaultEvent, type Transfer, type VaultEvent } from "@inlet/core";
import { NETWORK } from "./config";

export const server = new rpc.Server(NETWORK.rpcUrl);

/** Anything that can sign a transaction envelope for one address. */
export interface Signer {
  address: string;
  kind: "device" | "freighter" | "passkey";
  sign(envelopeXdr: string): Promise<string>;
  /** Smart accounts only: sign one authorization entry instead of the envelope. */
  authorize?(entry: xdr.SorobanAuthorizationEntry, latestLedger: number): Promise<xdr.SorobanAuthorizationEntry>;
}

const READ_SOURCE = new Account(Keypair.random().publicKey(), "0");

/** Read-only contract call by simulation: no account, fee or signature needed. */
export async function read(op: xdr.Operation): Promise<xdr.ScVal> {
  const tx = new TransactionBuilder(READ_SOURCE, { fee: "100", networkPassphrase: NETWORK.passphrase })
    .addOperation(op)
    .setTimeout(30)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim)) throw new ChainError(explain(sim.error));
  return sim.result!.retval;
}

export const readNative = async <T = unknown>(op: xdr.Operation) => scValToNative(await read(op)) as T;

export class ChainError extends Error {}

/** Turns contract error codes into sentences a person can act on. */
const CONTRACT_ERRORS: Record<number, string> = {
  2: "This invoice does not exist in that vault.",
  3: "The amount must be more than zero.",
  4: "This invoice is no longer open.",
  5: "The amount does not match the invoice.",
  6: "This invoice is past its due date.",
  7: "The payment has not arrived in the vault yet.",
  8: "The vault does not hold that much settled money.",
  9: "Only a paid invoice can be refunded.",
  // Raised by the token (Stellar Asset Contract), not the vault; the vault's own codes stop at 9.
  10: "Not enough balance for this transfer.",
  13: "The receiving account cannot hold that token yet. Add it first.",
};

export function explain(raw: string): string {
  const m = /Error\(Contract, #(\d+)\)/.exec(raw);
  if (m && CONTRACT_ERRORS[+m[1]]) return CONTRACT_ERRORS[+m[1]];
  if (/trustline entry is missing/i.test(raw)) return "This account cannot hold that token yet. Add it first.";
  if (/balance is not sufficient|resulting balance is not within/i.test(raw)) return "Not enough balance to pay this.";
  return raw.split("\n")[0].slice(0, 240);
}

export interface Sent {
  hash: string;
  ledger: number;
  result?: xdr.ScVal;
}

/** Builds, simulates (for contract calls), signs and submits one operation, then waits for it. */
export async function send(signer: Signer, op: xdr.Operation, opts: { classic?: boolean } = {}): Promise<Sent> {
  if (signer.authorize) return relay(signer, op);
  const account = await server.getAccount(signer.address);
  let tx = new TransactionBuilder(account, { fee: "1000000", networkPassphrase: NETWORK.passphrase })
    .addOperation(op)
    .setTimeout(120)
    .build();
  if (!opts.classic) {
    const sim = await server.simulateTransaction(tx);
    if (!rpc.Api.isSimulationSuccess(sim)) throw new ChainError(explain(sim.error));
    tx = rpc.assembleTransaction(tx, sim).build();
  }
  const signed = TransactionBuilder.fromXDR(await signer.sign(tx.toXDR()), NETWORK.passphrase);
  const sent = await server.sendTransaction(signed);
  if (sent.status === "ERROR") throw new ChainError("The network rejected the transaction. Try again.");
  for (let i = 0; i < 90; i++) {
    const res = await server.getTransaction(sent.hash);
    if (res.status === "SUCCESS") return { hash: sent.hash, ledger: res.ledger, result: res.returnValue };
    if (res.status === "FAILED") throw new ChainError("The transaction failed on-chain.");
    await sleep(800);
  }
  throw new ChainError("The network did not confirm in time. Check the explorer before retrying.");
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function accountExists(address: string): Promise<boolean> {
  try {
    await server.getAccount(address);
    return true;
  } catch {
    return false;
  }
}

export async function friendbot(address: string) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const r = await fetch(`${NETWORK.friendbotUrl}?addr=${address}`);
    if (r.ok || (await accountExists(address))) return;
    await sleep(1500 * attempt);
  }
  throw new ChainError("Friendbot could not fund the test account. Try again in a minute.");
}

/** Classic balances from Horizon: { "USDC:G...": "12.5", native: "9999" }. */
export async function balances(address: string): Promise<Record<string, string>> {
  const r = await fetch(`${NETWORK.horizonUrl}/accounts/${address}`);
  if (!r.ok) return {};
  const j = await r.json();
  const out: Record<string, string> = {};
  for (const b of j.balances ?? []) {
    out[b.asset_type === "native" ? "native" : `${b.asset_code}:${b.asset_issuer}`] = b.balance;
  }
  return out;
}

export const trustOp = (code: string, issuer: string) => Operation.changeTrust({ asset: new Asset(code, issuer) });

export async function latestLedger() {
  return (await server.getLatestLedger()).sequence;
}

/** The oldest ledger whose events the RPC still keeps (about 7 days back on the public testnet RPC). */
export async function oldestLedger() {
  return (await server.getHealth()).oldestLedger;
}

/** The ledger an event cursor points at (the cursor starts with a TOID: ledger << 32 | tx << 12 | op). */
const cursorLedger = (cursor: string) => Number(BigInt(cursor.split("-")[0]) >> 32n);

export type WatchHandlers = {
  transfer?: (t: Transfer) => void;
  vault?: (e: VaultEvent & { txHash: string; ledger: number }) => void;
  error?: (e: unknown) => void;
};

/**
 * Polls the chain for token transfers into `vault` and the vault's own events,
 * starting at `fromLedger`, and stops by itself once past `toLedger` if one is
 * given. Calls back once per event; returns a stop function.
 */
export function watch(
  a: { vault: string; tokens: string[]; fromLedger: number; toLedger?: number; everyMs?: number },
  on: WatchHandlers,
): () => void {
  let stopped = false;
  let cursor: string | undefined;
  const seen = new Set<string>();
  const toVault = new Address(a.vault).toScVal().toXDR("base64");
  (async () => {
    while (!stopped) {
      try {
        const res = await server.getEvents(
          cursor
            ? {
                cursor,
                filters: [
                  { type: "contract", contractIds: a.tokens, topics: [["*", "*", toVault, "*"]] },
                  { type: "contract", contractIds: [a.vault] },
                ],
                limit: 100,
              }
            : {
                startLedger: a.fromLedger,
                filters: [
                  { type: "contract", contractIds: a.tokens, topics: [["*", "*", toVault, "*"]] },
                  { type: "contract", contractIds: [a.vault] },
                ],
                limit: 100,
              },
        );
        for (const e of res.events) {
          if (seen.has(e.id)) continue;
          seen.add(e.id);
          const raw = { ...e, contractId: e.contractId?.toString() };
          if (raw.contractId === a.vault) {
            const v = parseVaultEvent(raw);
            if (v) on.vault?.(v);
          } else {
            const t = parseTransfer(raw);
            if (t && t.to === a.vault) on.transfer?.(t);
          }
        }
        cursor = res.cursor || cursor;
        if (a.toLedger != null && cursor && cursorLedger(cursor) >= a.toLedger) break;
      } catch (err) {
        on.error?.(err);
      }
      await sleep(a.everyMs ?? 1200);
    }
  })();
  return () => {
    stopped = true;
  };
}

/**
 * Smart-account path: simulate to learn which authorizations the call needs,
 * have the wallet sign its own entries, and hand `{ func, auth }` to the
 * testnet relayer, which pays the fee and submits.
 */
async function relay(signer: Signer, op: xdr.Operation): Promise<Sent> {
  const tx = new TransactionBuilder(new Account(Keypair.random().publicKey(), "0"), { fee: "100", networkPassphrase: NETWORK.passphrase })
    .addOperation(op)
    .setTimeout(30)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim)) throw new ChainError(explain(sim.error));
  const latest = (await server.getLatestLedger()).sequence;
  const auth = await Promise.all((sim.result?.auth ?? []).map((e) => signer.authorize!(e, latest)));
  const body = (op as unknown as { body: { invokeHostFunctionOp: { hostFunction: xdr.HostFunction } } }).body;
  const func = body.invokeHostFunctionOp.hostFunction;
  const r = await fetch("/api/relay", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ func: func.toXDR("base64"), auth: auth.map((a) => a.toXDR("base64")) }),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.success) throw new ChainError(explain(j.error ?? "The relayer did not answer."));
  const hash: string = j.data.hash;
  const res = await server.getTransaction(hash);
  if (res.status !== "SUCCESS") throw new ChainError("The transaction failed on-chain.");
  return { hash, ledger: res.ledger, result: res.returnValue };
}
