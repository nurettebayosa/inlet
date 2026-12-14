import { test } from "node:test";
import assert from "node:assert/strict";
import { StrKey } from "@stellar/stellar-sdk";
import {
  invoiceAddress,
  parseInvoiceAddress,
  belongsToVault,
  MAX_INVOICE_ID,
  InvalidInvoiceId,
  InvalidAddress,
} from "../src/index.ts";

// The vault deployed on testnet on 14 Dec 2026, and the W address the
// Stellar CLI accepted for its invoice 1001 (tx 5fd591da...).
const VAULT = "CCMKDKC42RLABUBODL4UXG4ARM2XALQI7RV2WC2RIKM4T5BYJJURQUQA";
const W_1001 = "WCMKDKC42RLABUBODL4UXG4ARM2XALQI7RV2WC2RIKM4T5BYJJURQAAAAAAAAAAD5GHSM";

test("matches the W address that paid invoice 1001 on testnet", () => {
  assert.equal(invoiceAddress(VAULT, 1001n), W_1001);
  assert.deepEqual(parseInvoiceAddress(W_1001), { vault: VAULT, id: 1001n });
});

test("round-trips the edges of the u64 range", () => {
  for (const id of [0n, 1n, 255n, 256n, 2n ** 32n, 2n ** 63n, MAX_INVOICE_ID]) {
    const w = invoiceAddress(VAULT, id);
    assert.ok(w.startsWith("W"), w);
    assert.ok(StrKey.isValidMuxedContract(w));
    assert.deepEqual(parseInvoiceAddress(w), { vault: VAULT, id });
  }
});

test("different ids give different addresses for the same vault", () => {
  const seen = new Set<string>();
  for (let i = 0n; i < 500n; i++) seen.add(invoiceAddress(VAULT, i));
  assert.equal(seen.size, 500);
});

test("accepts safe JS numbers", () => {
  assert.equal(invoiceAddress(VAULT, 1001), W_1001);
});

test("rejects ids outside u64", () => {
  assert.throws(() => invoiceAddress(VAULT, -1n), InvalidInvoiceId);
  assert.throws(() => invoiceAddress(VAULT, MAX_INVOICE_ID + 1n), InvalidInvoiceId);
  assert.throws(() => invoiceAddress(VAULT, 1.5), InvalidInvoiceId);
  assert.throws(() => invoiceAddress(VAULT, Number.MAX_SAFE_INTEGER + 2), InvalidInvoiceId);
});

test("rejects a vault that is not a contract ID", () => {
  const g = "GDHTYOTINVZ2VIE3KANJT66XZY7NYA7K4VNRMVQBOMQS25CPVUG2BDSZ";
  assert.throws(() => invoiceAddress(g, 1n), InvalidAddress);
  assert.throws(() => invoiceAddress(W_1001, 1n), InvalidAddress);
  assert.throws(() => invoiceAddress("", 1n), InvalidAddress);
});

test("parse rejects anything but a W address", () => {
  assert.throws(() => parseInvoiceAddress(VAULT), InvalidAddress);
  assert.throws(() => parseInvoiceAddress(W_1001.slice(0, -1) + "A"), InvalidAddress);
  assert.throws(() => parseInvoiceAddress("M" + W_1001.slice(1)), InvalidAddress);
});

test("belongsToVault", () => {
  const other = StrKey.encodeContract(Buffer.alloc(32, 7));
  assert.equal(belongsToVault(W_1001, VAULT), true);
  assert.equal(belongsToVault(W_1001, other), false);
  assert.equal(belongsToVault("nonsense", VAULT), false);
});
