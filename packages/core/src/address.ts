import { StrKey } from "@stellar/stellar-sdk";

/** Largest invoice id a muxed address can carry (u64). */
export const MAX_INVOICE_ID = (1n << 64n) - 1n;

export class InvalidInvoiceId extends Error {
  constructor(id: bigint) {
    super(`Invoice id must be a whole number from 0 to ${MAX_INVOICE_ID}; got ${id}`);
    this.name = "InvalidInvoiceId";
  }
}

export class InvalidAddress extends Error {
  constructor(value: string, expected: string) {
    super(`Expected ${expected}; got "${value}"`);
    this.name = "InvalidAddress";
  }
}

function toId(id: bigint | number): bigint {
  if (typeof id === "number" && !Number.isSafeInteger(id)) {
    throw new InvalidInvoiceId(BigInt(Math.trunc(id)));
  }
  const big = BigInt(id);
  if (big < 0n || big > MAX_INVOICE_ID) throw new InvalidInvoiceId(big);
  return big;
}

/**
 * The pay-in address of invoice `id` in vault `vault` (a `C...` contract ID):
 * a CAP-84 muxed contract address, `W...`, carrying the id in its last 8 bytes.
 */
export function invoiceAddress(vault: string, id: bigint | number): string {
  if (!StrKey.isValidContract(vault)) throw new InvalidAddress(vault, "a contract ID (C...)");
  const n = toId(id);
  // Plain Uint8Array/DataView so this also runs in the browser without a Buffer polyfill.
  const payload = new Uint8Array(40);
  payload.set(StrKey.decodeContract(vault), 0);
  new DataView(payload.buffer).setBigUint64(32, n, false);
  return StrKey.encodeMuxedContract(payload as Buffer);
}

/** Splits a `W...` address back into its vault contract ID and invoice id. */
export function parseInvoiceAddress(address: string): { vault: string; id: bigint } {
  if (!StrKey.isValidMuxedContract(address)) {
    throw new InvalidAddress(address, "a muxed contract address (W...)");
  }
  const payload = new Uint8Array(StrKey.decodeMuxedContract(address));
  return {
    vault: StrKey.encodeContract(payload.slice(0, 32) as Buffer),
    id: new DataView(payload.buffer).getBigUint64(32, false),
  };
}

/** True when `address` is the pay-in address of an invoice in `vault`. */
export function belongsToVault(address: string, vault: string): boolean {
  try {
    return parseInvoiceAddress(address).vault === vault;
  } catch {
    return false;
  }
}
