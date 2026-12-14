import { Address, Operation, nativeToScVal, scValToNative, xdr } from "@stellar/stellar-sdk";
import { invoiceAddress } from "./address.ts";

/**
 * Operation builders for the Inlet contracts. They only build operations; the
 * caller decides how to sign (CLI key, wallet, passkey smart account).
 */

const u64 = (n: bigint | number) => nativeToScVal(BigInt(n), { type: "u64" });
const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });
const addr = (a: string) => new Address(a).toScVal();
const bytes32 = (b: Uint8Array | string) => {
  const buf = typeof b === "string" ? Buffer.from(b, "hex") : Buffer.from(b);
  if (buf.length !== 32) throw new Error(`Expected 32 bytes, got ${buf.length}`);
  return nativeToScVal(buf, { type: "bytes" });
};

const invoke = (contract: string, fn: string, args: xdr.ScVal[]) =>
  Operation.invokeContractFunction({ contract, function: fn, args });

export const factoryOps = {
  createVault: (factory: string, owner: string) => invoke(factory, "create_vault", [addr(owner)]),
  vaultOf: (factory: string, owner: string) => invoke(factory, "vault_of", [addr(owner)]),
  vaultAddress: (factory: string, owner: string) => invoke(factory, "vault_address", [addr(owner)]),
};

export const vaultOps = {
  createInvoice: (vault: string, a: { token: string; amount: bigint; due?: bigint; refHash: Uint8Array | string }) =>
    invoke(vault, "create_invoice", [addr(a.token), i128(a.amount), u64(a.due ?? 0n), bytes32(a.refHash)]),
  pay: (vault: string, id: bigint, from: string, amount: bigint) =>
    invoke(vault, "pay", [u64(id), addr(from), i128(amount)]),
  recordExternal: (vault: string, id: bigint, txHash: string) =>
    invoke(vault, "record_external", [u64(id), bytes32(txHash)]),
  cancel: (vault: string, id: bigint) => invoke(vault, "cancel", [u64(id)]),
  refund: (vault: string, id: bigint, to: string) => invoke(vault, "refund", [u64(id), addr(to)]),
  withdraw: (vault: string, token: string, to: string, amount: bigint) =>
    invoke(vault, "withdraw", [addr(token), addr(to), i128(amount)]),
  invoice: (vault: string, id: bigint) => invoke(vault, "invoice", [u64(id)]),
  invoices: (vault: string, start: bigint, limit: number) =>
    invoke(vault, "invoices", [u64(start), nativeToScVal(limit, { type: "u32" })]),
  invoiceCount: (vault: string) => invoke(vault, "invoice_count", []),
  booked: (vault: string, token: string) => invoke(vault, "booked", [addr(token)]),
  owner: (vault: string) => invoke(vault, "owner", []),
};

/**
 * A plain SEP-41 transfer to an invoice's W address: what any wallet or
 * exchange that supports CAP-84 sends. The vault is not called.
 */
export function transferToInvoice(a: { token: string; from: string; vault: string; id: bigint; amount: bigint }) {
  return invoke(a.token, "transfer", [addr(a.from), addr(invoiceAddress(a.vault, a.id)), i128(a.amount)]);
}

export type InvoiceStatus = "Open" | "Paid" | "PaidExternal" | "Cancelled" | "Refunded";

export interface Invoice {
  id: bigint;
  token: string;
  amount: bigint;
  due: bigint;
  refHash: string;
  status: InvoiceStatus;
  payer: string | null;
  externalTx: string | null;
  settledLedger: number;
}

const hex = (v: unknown) => (v == null ? null : Buffer.from(v as Uint8Array).toString("hex"));

/** Turns the contract's `Invoice` struct (as `scValToNative` returns it) into a typed record. */
export function decodeInvoice(id: bigint, raw: any): Invoice {
  const status = (Array.isArray(raw.status) ? raw.status[0] : raw.status) as InvoiceStatus;
  return {
    id,
    token: raw.token,
    amount: BigInt(raw.amount),
    due: BigInt(raw.due),
    refHash: hex(raw.ref_hash) ?? "",
    status,
    payer: raw.payer ?? null,
    externalTx: hex(raw.external_tx),
    settledLedger: Number(raw.settled_ledger),
  };
}

/** Decodes the return value of `invoices(start, limit)`. */
export function decodeInvoicePage(retval: xdr.ScVal): Invoice[] {
  const rows = scValToNative(retval) as [bigint, any][];
  return rows.map(([id, raw]) => decodeInvoice(BigInt(id), raw));
}
