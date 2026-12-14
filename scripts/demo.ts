/**
 * One-command testnet demo of Inlet. Run: npm run demo
 *
 *   1. throwaway testnet accounts (freelancer, two clients, a test-USDC issuer), funded by Friendbot
 *   2. the freelancer gets a vault from the Inlet factory
 *   3. the freelancer opens two invoices; each gets its own W pay-in address
 *   4. client A pays invoice 1 through the vault (`pay`): settled on-chain in the same transaction
 *   5. client B pays invoice 2 with a plain token transfer to its W address: no memo, no vault call
 *   6. the transfer event is matched to invoice 2 by `to_muxed_id`, and the freelancer records it
 *
 * The "USDC" here is issued by a throwaway testnet account created by this script,
 * not by Circle. Nothing here touches mainnet or any key you own.
 */
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  Address,
  Asset,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  scValToNative,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";
import {
  invoiceAddress,
  parseTransfer,
  toStroops,
  fromStroops,
  factoryOps,
  vaultOps,
  transferToInvoice,
  decodeInvoice,
  type Transfer,
} from "@inlet/core";

const deployments = JSON.parse(readFileSync(new URL("../deployments/testnet.json", import.meta.url), "utf8"));
const RPC_URL = process.env.INLET_RPC_URL ?? deployments.rpcUrl;
const FACTORY = process.env.INLET_FACTORY ?? deployments.factory;
const PASSPHRASE = Networks.TESTNET;
const server = new rpc.Server(RPC_URL);

const plain = process.argv.includes("--plain") || !process.stdout.isTTY || !!process.env.NO_COLOR;
const c = (code: string, s: string) => (plain ? s : `\x1b[${code}m${s}\x1b[0m`);
const dim = (s: string) => c("2", s);
const bold = (s: string) => c("1", s);
const green = (s: string) => c("32", s);
const step = (n: number, s: string) => console.log(`\n${bold(`${n}.`)} ${s}`);
const link = (kind: "tx" | "contract", id: string) => dim(`https://stellar.expert/explorer/testnet/${kind}/${id}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function fund(kp: Keypair) {
  for (let attempt = 1; ; attempt++) {
    const r = await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`);
    if (r.ok) return;
    if (attempt === 3) throw new Error(`Friendbot failed for ${kp.publicKey()}: ${r.status}`);
    await sleep(2000 * attempt);
  }
}

/** Builds, signs and submits one operation and waits for the result. Contract calls are simulated first. */
async function submit(kp: Keypair, op: xdr.Operation, classic = false) {
  const account = await server.getAccount(kp.publicKey());
  let tx = new TransactionBuilder(account, { fee: "1000000", networkPassphrase: PASSPHRASE })
    .addOperation(op)
    .setTimeout(60)
    .build();
  if (!classic) tx = await server.prepareTransaction(tx);
  tx.sign(kp);
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error(`Rejected: ${JSON.stringify(sent.errorResult)}`);
  for (let i = 0; i < 60; i++) {
    const res = await server.getTransaction(sent.hash);
    if (res.status === "SUCCESS") return { hash: sent.hash, ledger: res.ledger, result: res.returnValue };
    if (res.status === "FAILED") throw new Error(`Transaction ${sent.hash} failed`);
    await sleep(1000);
  }
  throw new Error(`Timed out waiting for ${sent.hash}`);
}

/** Read-only contract call through simulation: no fee, no signature. */
async function read(source: string, op: xdr.Operation) {
  const account = await server.getAccount(source);
  const tx = new TransactionBuilder(account, { fee: "100", networkPassphrase: PASSPHRASE })
    .addOperation(op)
    .setTimeout(30)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim)) throw new Error(`Read failed: ${sim.error}`);
  return sim.result!.retval;
}

async function waitForTransfer(token: string, vault: string, txHash: string, startLedger: number): Promise<Transfer> {
  const toVault = new Address(vault).toScVal().toXDR("base64");
  for (;;) {
    const res = await server.getEvents({
      startLedger,
      filters: [{ type: "contract", contractIds: [token], topics: [["*", "*", toVault, "*"]] }],
      limit: 50,
    });
    const hit = res.events.map(parseTransfer).find((t) => t?.txHash === txHash);
    if (hit) return hit;
    await sleep(700);
  }
}

async function main() {
  console.log(bold("Inlet testnet demo"), dim(`factory ${FACTORY}`));

  step(1, "Throwaway testnet accounts, funded by Friendbot");
  const [freelancer, clientA, clientB, issuer] = [0, 1, 2, 3].map(() => Keypair.random());
  await Promise.all([freelancer, clientA, clientB, issuer].map(fund));
  console.log(`   freelancer ${freelancer.publicKey()}`);
  console.log(`   client A   ${clientA.publicKey()}`);
  console.log(`   client B   ${clientB.publicKey()}`);

  const usdc = new Asset("USDC", issuer.publicKey());
  const token = usdc.contractId(PASSPHRASE);
  await submit(issuer, Operation.createStellarAssetContract({ asset: usdc }));
  for (const client of [clientA, clientB]) {
    await submit(client, Operation.changeTrust({ asset: usdc }), true);
    await submit(issuer, Operation.payment({ destination: client.publicKey(), asset: usdc, amount: "500" }), true);
  }
  console.log(`   test USDC ${dim(token)} ${dim("(throwaway issuer, not Circle)")}; 500 sent to each client`);

  step(2, "The freelancer gets a vault from the Inlet factory");
  const created = await submit(freelancer, factoryOps.createVault(FACTORY, freelancer.publicKey()));
  const vault = Address.fromScVal(created.result!).toString();
  console.log(`   vault ${bold(vault)}`);
  console.log(`   ${link("contract", vault)}`);

  step(3, "Two invoices, each with its own pay-in address");
  const invoices = [
    { what: "Landing page copy, 1,200 words", amount: toStroops("180") },
    { what: "Logo design, two rounds of revisions", amount: toStroops("250") },
  ];
  const ids: bigint[] = [];
  for (const inv of invoices) {
    const refHash = createHash("sha256").update(inv.what).digest();
    const res = await submit(freelancer, vaultOps.createInvoice(vault, { token, amount: inv.amount, refHash }));
    const id = BigInt(scValToNative(res.result!));
    ids.push(id);
    console.log(`   #${id} ${inv.what}: ${fromStroops(inv.amount, 2)} USDC`);
    console.log(`      pay to ${green(invoiceAddress(vault, id))}`);
  }

  step(4, `Client A pays #${ids[0]} through the vault: settled on-chain in the same transaction`);
  const viaPay = await submit(clientA, vaultOps.pay(vault, ids[0], clientA.publicKey(), invoices[0].amount));
  const first = decodeInvoice(ids[0], scValToNative(await read(freelancer.publicKey(), vaultOps.invoice(vault, ids[0]))));
  console.log(`   #${ids[0]}: ${green(first.status)}, payer ${first.payer}`);
  console.log(`   ${link("tx", viaPay.hash)}`);

  step(5, `Client B pays #${ids[1]} from a plain wallet: one transfer to the W address, no memo`);
  const startLedger = (await server.getLatestLedger()).sequence;
  const t0 = performance.now();
  const direct = await submit(
    clientB,
    transferToInvoice({ token, from: clientB.publicKey(), vault, id: ids[1], amount: invoices[1].amount }),
  );
  const seen = await waitForTransfer(token, vault, direct.hash, startLedger);
  const seconds = ((performance.now() - t0) / 1000).toFixed(1);
  console.log(`   token event: ${fromStroops(seen.amount, 2)} USDC to the vault, to_muxed_id = ${bold(String(seen.toMuxedId))}`);
  console.log(`   matched to invoice #${seen.toMuxedId} ${green(`${seconds} s`)} after client B pressed send`);
  console.log(`   ${link("tx", direct.hash)}`);

  step(6, "The freelancer records it; the contract checks the money is really in the vault");
  await submit(freelancer, vaultOps.recordExternal(vault, seen.toMuxedId!, direct.hash));
  const second = decodeInvoice(ids[1], scValToNative(await read(freelancer.publicKey(), vaultOps.invoice(vault, ids[1]))));
  const booked = scValToNative(await read(freelancer.publicKey(), vaultOps.booked(vault, token))) as bigint;
  console.log(`   #${ids[1]}: ${green(second.status)}, payment tx ${second.externalTx}`);
  console.log(`   vault holds ${bold(fromStroops(booked, 2))} USDC, all of it matched to invoices`);
}

main().catch((e) => {
  console.error("\nDemo failed:", e instanceof Error ? e.message : e);
  process.exit(1);
});
