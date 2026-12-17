import { test } from "node:test";
import assert from "node:assert/strict";
import { fillBirths, type LookupResponse } from "../src/index.ts";

// The shape Mercury returned for an Inlet wallet on testnet, 17 Dec 2026.
const missing = (): LookupResponse => ({
  credentialId: "d7aac0736ebcc744a51351e6d62f3a829dbf176835c3b7cf86f66762826baff1",
  contracts: [
    {
      contract_id: "CA74L4TYU5CUT7ZHKI6OLMHGPZEQ75WOLSUWKBWXMCHSS4CGXORNICB3",
      birth_wasm_hash: null,
      creation_transaction_hash: null,
      creation_ledger: null,
      current_wasm_hash: "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1",
      derived_address: true,
      collision: false,
      incomplete: true,
      incompleteReasons: ["missing_birth"],
    },
  ],
  count: 1,
  schema: 2,
  complete: false,
  indexed_through_ledger: 6290081,
  incompleteReasons: ["reducer_errors"],
});
const birth = { txHash: "ab".repeat(32), ledger: 6290043, wasmHash: "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1" };

test("fills a missing birth and completes the lookup", async () => {
  const r = await fillBirths(missing(), async () => birth);
  assert.equal(r.complete, true);
  assert.equal(r.incompleteReasons, undefined);
  const c = r.contracts[0];
  assert.equal(c.incomplete, false);
  assert.equal(c.incompleteReasons, undefined);
  assert.equal(c.creation_transaction_hash, birth.txHash);
  assert.equal(c.creation_ledger, 6290043);
  assert.equal(c.birth_wasm_hash, birth.wasmHash);
});

test("leaves the lookup incomplete when the deployment is not found", async () => {
  const r = await fillBirths(missing(), async () => null);
  assert.equal(r.complete, false);
  assert.deepEqual(r.contracts[0].incompleteReasons, ["missing_birth"]);
});

test("does not touch candidates missing more than their birth, or not at the derived address", async () => {
  const other = missing();
  other.contracts[0].incompleteReasons = ["missing_birth", "missing_signers"];
  let asked = 0;
  const r1 = await fillBirths(other, async () => (asked++, birth));
  assert.equal(r1.complete, false);
  const notDerived = missing();
  notDerived.contracts[0].derived_address = false;
  const r2 = await fillBirths(notDerived, async () => (asked++, birth));
  assert.equal(r2.complete, false);
  assert.equal(asked, 0);
});

test("keeps the lookup incomplete for lookup-level reasons it cannot vouch for", async () => {
  const r0 = missing();
  r0.incompleteReasons = ["truncated"];
  const r = await fillBirths(r0, async () => birth);
  assert.equal(r.contracts[0].incomplete, false);
  assert.equal(r.complete, false);
});

test("passes a complete lookup through unchanged", async () => {
  const done = { ...missing(), complete: true, incompleteReasons: undefined };
  assert.equal(await fillBirths(done, async () => { throw new Error("not called"); }), done);
});
