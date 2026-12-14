import { toHex } from "./bytes.ts";

/**
 * The human side of an invoice: who bills whom, for what. It is not stored
 * anywhere by Inlet. It travels inside the payment link, and its SHA-256 is
 * the invoice's `ref_hash` on-chain, so the pay page can prove the text a
 * client sees is the text the freelancer signed.
 */
export interface InvoiceDoc {
  v: 1;
  from: string;
  to: string;
  items: { what: string; amount: string }[];
  note?: string;
}

const MAX_LINK_BYTES = 1500;

/** JSON with keys sorted at every level, so the same invoice always hashes the same. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export async function docHash(doc: InvoiceDoc): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalJson(doc));
  return toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(s: string): Uint8Array {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=");
  const bin = atob(b64);
  return Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
}

export function encodeDoc(doc: InvoiceDoc): string {
  const bytes = new TextEncoder().encode(canonicalJson(doc));
  if (bytes.length > MAX_LINK_BYTES) {
    throw new Error(`Invoice text is too long for a link (${bytes.length} bytes, limit ${MAX_LINK_BYTES})`);
  }
  return toBase64Url(bytes);
}

/** Parses a doc from a link. Returns null for anything malformed rather than throwing at a client. */
export function decodeDoc(s: string): InvoiceDoc | null {
  try {
    const doc = JSON.parse(new TextDecoder().decode(fromBase64Url(s)));
    const ok =
      doc?.v === 1 &&
      typeof doc.from === "string" &&
      typeof doc.to === "string" &&
      Array.isArray(doc.items) &&
      doc.items.every((i: any) => typeof i?.what === "string" && typeof i?.amount === "string") &&
      (doc.note === undefined || typeof doc.note === "string");
    return ok ? (doc as InvoiceDoc) : null;
  } catch {
    return null;
  }
}
