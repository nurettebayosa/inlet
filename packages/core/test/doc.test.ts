import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalJson, docHash, encodeDoc, decodeDoc, type InvoiceDoc } from "../src/index.ts";

const doc: InvoiceDoc = {
  v: 1,
  from: "Rina Santoso, illustrator",
  to: "Northwind Studio GmbH",
  items: [
    { what: "Logo design", amount: "200.00" },
    { what: "Two rounds of revisions", amount: "50.00" },
  ],
  note: "Thank you! Ünïcödé and emoji ✓ survive the link.",
};

test("canonical JSON ignores key order", () => {
  const shuffled = { note: doc.note, items: doc.items, to: doc.to, v: 1, from: doc.from };
  assert.equal(canonicalJson(shuffled), canonicalJson(doc));
});

test("link round-trip keeps every character", () => {
  const link = encodeDoc(doc);
  assert.match(link, /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(decodeDoc(link), doc);
});

test("hash is stable and changes when any text changes", async () => {
  const h = await docHash(doc);
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.equal(await docHash(structuredClone(doc)), h);
  const edited = structuredClone(doc);
  edited.items[0].amount = "20.00";
  assert.notEqual(await docHash(edited), h);
});

test("decodeDoc rejects garbage and wrong shapes", () => {
  assert.equal(decodeDoc("!!!"), null);
  assert.equal(decodeDoc(""), null);
  const wrong = Buffer.from(JSON.stringify({ v: 2, from: "a", to: "b", items: [] })).toString("base64url");
  assert.equal(decodeDoc(wrong), null);
  const badItem = Buffer.from(JSON.stringify({ v: 1, from: "a", to: "b", items: [{ what: 1 }] })).toString("base64url");
  assert.equal(decodeDoc(badItem), null);
});

test("refuses text too long for a link", () => {
  const long = { ...doc, note: "x".repeat(2000) };
  assert.throws(() => encodeDoc(long), /too long/);
});
