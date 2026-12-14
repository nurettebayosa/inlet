import { scValToNative, xdr } from "@stellar/stellar-sdk";
import { toHex } from "./bytes.ts";

/** The fields of an RPC `getEvents` entry this package reads. */
export interface RawEvent {
  contractId?: { toString(): string } | string;
  topic: xdr.ScVal[];
  value: xdr.ScVal;
  txHash: string;
  ledger: number;
  ledgerClosedAt?: string;
  id?: string;
}

/** A token transfer, with the muxed id the token reported for the recipient. */
export interface Transfer {
  token: string;
  from: string;
  /** The recipient's plain address: a muxed recipient is reported without its id here. */
  to: string;
  amount: bigint;
  /** CAP-84 / SEP-41: the id of the muxed recipient, or null for a plain one. */
  toMuxedId: bigint | null;
  txHash: string;
  ledger: number;
  at?: string;
  eventId?: string;
}

/** The ScVal's variant name. JS SDK 17 exposes it as `.type`; older XDR objects as `.switch().name`. */
function kind(v: xdr.ScVal | undefined): string | undefined {
  if (!v) return undefined;
  const any = v as unknown as { type?: string; switch?: () => { name: string } };
  return any.type ?? any.switch?.().name;
}

function symbol(v: xdr.ScVal | undefined): string | null {
  return kind(v) === "scvSymbol" ? String(scValToNative(v!)) : null;
}

function contractIdOf(e: RawEvent): string {
  return typeof e.contractId === "string" ? e.contractId : (e.contractId?.toString() ?? "");
}

/**
 * Reads a SEP-41 `transfer` event. Accepts both data shapes: the current
 * `{ amount, to_muxed_id }` map and the legacy bare `i128` amount.
 * Returns null for any other event.
 */
export function parseTransfer(e: RawEvent): Transfer | null {
  if (symbol(e.topic[0]) !== "transfer" || e.topic.length < 3) return null;
  const from = scValToNative(e.topic[1]) as string;
  const to = scValToNative(e.topic[2]) as string;
  let amount: bigint;
  let toMuxedId: bigint | null = null;
  if (kind(e.value) === "scvMap") {
    const data = scValToNative(e.value) as { amount: bigint; to_muxed_id?: bigint | null };
    amount = BigInt(data.amount);
    toMuxedId = data.to_muxed_id == null ? null : BigInt(data.to_muxed_id);
  } else {
    amount = BigInt(scValToNative(e.value) as bigint);
  }
  return {
    token: contractIdOf(e),
    from,
    to,
    amount,
    toMuxedId,
    txHash: e.txHash,
    ledger: e.ledger,
    at: e.ledgerClosedAt,
    eventId: e.id,
  };
}

/** An event emitted by an Inlet vault. */
export type VaultEvent =
  | { kind: "invoice_created"; id: bigint; token: string; amount: bigint; due: bigint }
  | {
      kind: "invoice_paid";
      id: bigint;
      token: string;
      amount: bigint;
      payer: string | null;
      externalTx: string | null;
    }
  | { kind: "invoice_cancelled"; id: bigint }
  | { kind: "invoice_refunded"; id: bigint; to: string; amount: bigint }
  | { kind: "withdrawn"; token: string; to: string; amount: bigint };

export function parseVaultEvent(e: RawEvent): (VaultEvent & { txHash: string; ledger: number }) | null {
  const name = symbol(e.topic[0]);
  const meta = { txHash: e.txHash, ledger: e.ledger };
  const data = (kind(e.value) === "scvMap" ? scValToNative(e.value) : {}) as Record<string, unknown>;
  const hex = (v: unknown) => (v == null ? null : toHex(v as Uint8Array));
  switch (name) {
    case "invoice_created":
      return {
        kind: name,
        id: BigInt(scValToNative(e.topic[1])),
        token: data.token as string,
        amount: BigInt(data.amount as bigint),
        due: BigInt(data.due as bigint),
        ...meta,
      };
    case "invoice_paid":
      return {
        kind: name,
        id: BigInt(scValToNative(e.topic[1])),
        token: data.token as string,
        amount: BigInt(data.amount as bigint),
        payer: (data.payer as string | undefined) ?? null,
        externalTx: hex(data.external_tx),
        ...meta,
      };
    case "invoice_cancelled":
      return { kind: name, id: BigInt(scValToNative(e.topic[1])), ...meta };
    case "invoice_refunded":
      return {
        kind: name,
        id: BigInt(scValToNative(e.topic[1])),
        to: data.to as string,
        amount: BigInt(data.amount as bigint),
        ...meta,
      };
    case "withdrawn":
      return {
        kind: name,
        token: scValToNative(e.topic[1]) as string,
        to: data.to as string,
        amount: BigInt(data.amount as bigint),
        ...meta,
      };
    default:
      return null;
  }
}
