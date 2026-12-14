import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { xdr, nativeToScVal, Address } from "@stellar/stellar-sdk";
import { toStroops, fromStroops, parseTransfer, parseVaultEvent, type RawEvent } from "../src/index.ts";

test("toStroops / fromStroops", () => {
  assert.equal(toStroops("25"), 250_000_000n);
  assert.equal(toStroops("12.5"), 125_000_000n);
  assert.equal(toStroops("0.0000001"), 1n);
  assert.equal(fromStroops(125_000_000n), "12.5");
  assert.equal(fromStroops(125_000_000n, 2), "12.50");
  assert.equal(fromStroops(1n), "0.0000001");
  assert.equal(fromStroops(0n), "0");
  assert.throws(() => toStroops("0.00000001"));
  assert.throws(() => toStroops("-1"));
  assert.throws(() => toStroops("1e3"));
  for (const s of ["0", "1", "999.9999999", "123456789.1234567"]) {
    assert.equal(fromStroops(toStroops(s)), s);
  }
});

// Events captured from testnet on 14 Dec 2026: invoice 1001 paid by a direct
// transfer to its W address, then invoice 1002 paid through `pay()`.
const fixtures: RawEvent[] = JSON.parse(
  readFileSync(new URL("./fixtures/testnet-events.json", import.meta.url), "utf8"),
).map((e: any) => ({
  ...e,
  topic: e.topic.map((t: string) => xdr.ScVal.fromXDR(t, "base64")),
  value: xdr.ScVal.fromXDR(e.value, "base64"),
}));

const VAULT = "CCMKDKC42RLABUBODL4UXG4ARM2XALQI7RV2WC2RIKM4T5BYJJURQUQA";
const CLIENT = "GDHTYOTINVZ2VIE3KANJT66XZY7NYA7K4VNRMVQBOMQS25CPVUG2BDSZ";

test("a direct payment to a W address reports the invoice id", () => {
  const t = parseTransfer(fixtures.find((e) => e.txHash.startsWith("5fd591da"))!);
  assert.ok(t);
  assert.equal(t.from, CLIENT);
  assert.equal(t.to, VAULT);
  assert.equal(t.amount, 250_000_000n);
  assert.equal(t.toMuxedId, 1001n);
});

test("a payment through pay() has no muxed id", () => {
  const e = fixtures.find((e) => e.txHash.startsWith("35a34141") && e.contractId !== VAULT)!;
  const t = parseTransfer(e);
  assert.ok(t);
  assert.equal(t.amount, 120_000_000n);
  assert.equal(t.toMuxedId, null);
});

test("vault events parse into typed records", () => {
  const parsed = fixtures
    .filter((e) => e.contractId === VAULT)
    .map(parseVaultEvent)
    .filter((e) => e !== null);
  const external = parsed.find((e) => e.kind === "invoice_paid" && e.id === 1001n);
  assert.ok(external && external.kind === "invoice_paid");
  assert.equal(external.payer, null);
  assert.equal(external.externalTx, "5fd591daf3f3a68131677238287082c84a06df48b07d5b6dababbcfa65547afd");
  const direct = parsed.find((e) => e.kind === "invoice_paid" && e.id === 1002n);
  assert.ok(direct && direct.kind === "invoice_paid");
  assert.equal(direct.payer, CLIENT);
  assert.equal(direct.amount, 120_000_000n);
  assert.ok(parsed.some((e) => e.kind === "invoice_created" && e.id === 1002n));
});

test("a legacy transfer with a bare i128 amount still parses", () => {
  const e: RawEvent = {
    contractId: VAULT,
    topic: [
      xdr.ScVal.scvSymbol("transfer"),
      nativeToScVal(Address.fromString(CLIENT)),
      nativeToScVal(Address.fromString(VAULT)),
    ],
    value: nativeToScVal(42n, { type: "i128" }),
    txHash: "00",
    ledger: 1,
  };
  assert.deepEqual(
    { amount: parseTransfer(e)!.amount, id: parseTransfer(e)!.toMuxedId },
    { amount: 42n, id: null },
  );
});

test("other events are ignored", () => {
  const e: RawEvent = {
    topic: [xdr.ScVal.scvSymbol("mint")],
    value: nativeToScVal(1n, { type: "i128" }),
    txHash: "00",
    ledger: 1,
  };
  assert.equal(parseTransfer(e), null);
  assert.equal(parseVaultEvent(e), null);
});
