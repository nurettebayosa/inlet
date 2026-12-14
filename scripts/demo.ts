/**
 * One-command testnet demo of Inlet:
 *
 *   1. makes two throwaway testnet accounts (freelancer, client) and funds them with Friendbot
 *   2. deploys a fresh vault owned by the freelancer
 *   3. opens an invoice and prints its W pay-in address
 *   4. the client pays that W address with a plain token transfer (no memo, no vault call)
 *   5. watches the chain until the transfer event naming the invoice shows up
 *   6. the freelancer records it, and the contract confirms the funds are there
 *
 * Run: npm run demo            (uses the built WASM if present, else the one already on testnet)
 * Nothing here touches mainnet or any key you own.
 */
import { readFileSync, existsSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import {
  Address,
  Asset,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";
import { invoiceAddress, parseTransfer, toStroops, fromStroops } from "@inlet/core";

const RPC_URL = process.env.INLET_RPC_URL ?? "https://soroban-testnet.stellar.org";
const PASSPHRASE = Networks.TESTNET;
const server = new rpc.Server(RPC_URL);
const deployments = JSON.parse(readFileSync(new URL("../deployments/testnet.json", import.meta.url), "utf8"));
const WASM_PATH = new URL("../target/wasm32v1-none/release/inlet_vault.wasm", import.meta.url);

const plain = process.argv.includes("--plain") || !process.stdout.isTTY;
const c = (code: string, s: string) => (plain ? s : `\x1b[${code}m${s}\x1b[0m`);
const dim = (s: string) => c("2", s);
const bold = (s: string) => c("1", s);
const green = (s: string) => c("32", s);
const step = (n: number, s: string) => console.log(`\n${bold(`${n}.`)} ${s}`);
const expert = (kind: "tx" | "contract", id: string) =>
  dim(`https://stellar.expert/explorer/testnet/${kind}/${id}`);

async function fund(kp: Keypair) {
  const r = await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`);
  if (!r.ok && r.status !== 400) throw new Error(`Friendbot failed: ${r.status} ${await r.text()}`);
}

async function submit(kp: Keypair, op: xdr.Operation) {
  const account = await server.getAccount(kp.publicKey());
  let tx = new TransactionBuilder(account, { fee: "1000000", networkPassphrase: PASSPHRASE })
    .addOperation(op)
    .setTimeout(60)
    .build();
  tx = await server.prepareTransaction(tx);
  tx.sign(kp);
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error(`Rejected: ${JSON.stringify(sent.errorResult)}`);
  for (let i = 0; i < 40; i++) {
    const res = await server.getTransaction(sent.hash);
    if (res.status === "SUCCESS") return { hash: sent.hash, ledger: res.ledger, result: res.returnValue };
    if (res.status === "FAILED") throw new Error(`Transaction ${sent.hash} failed`);
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`Timed out waiting for ${sent.hash}`);
}

const call = (contract: string, fn: string, args: xdr.ScVal[]) =>
  Operation.invokeContractFunction({ contract, function: fn, args });

async function read(source: string, contract: string, fn: string, args: xdr.ScVal[]) {
  const account = await server.getAccount(source);
  const tx = new TransactionBuilder(account, { fee: "100", networkPassphrase: PASSPHRASE })
    .addOperation(call(contract, fn, args))
    .setTimeout(30)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim)) throw new Error(`Read ${fn} failed: ${sim.error}`);
  return scValToNative(sim.result!.retval);
}

async function wasmHash(owner: Keypair): Promise<Buffer> {
  if (existsSync(WASM_PATH)) {
    const wasm = readFileSync(WASM_PATH);
    const hash = createHash("sha256").update(wasm).digest();
    console.log(dim(`   uploading local build ${hash.toString("hex").slice(0, 12)}...`));
    await submit(owner, Operation.uploadContractWasm({ wasm }));
    return hash;
  }
  console.log(dim(`   no local build; reusing the WASM already on testnet`));
  return Buffer.from(deployments.wasmHash, "hex");
}

async function main() {
  console.log(bold("Inlet testnet demo"), dim(`(${RPC_URL})`));

  step(1, "Two throwaway testnet accounts, funded by Friendbot");
  const freelancer = Keypair.random();
  const client = Keypair.random();
  await Promise.all([fund(freelancer), fund(client)]);
  console.log(`   freelancer ${freelancer.publicKey()}`);
  console.log(`   client     ${client.publicKey()}`);

  step(2, "Deploy a vault owned by the freelancer");
  const hash = await wasmHash(freelancer);
  const deployed = await submit(
    freelancer,
    Operation.createCustomContract({
      address: new Address(freelancer.publicKey()),
      wasmHash: hash,
      salt: randomBytes(32),
      constructorArgs: [new Address(freelancer.publicKey()).toScVal()],
    }),
  );
  const vault = Address.fromScVal(deployed.result!).toString();
  console.log(`   vault ${bold(vault)}`);
  console.log(`   ${expert("contract", vault)}`);

  step(3, "Open an invoice");
  const token = Asset.native().contractId(PASSPHRASE);
  const invoiceId = BigInt(Date.now() % 1_000_000);
  const amount = toStroops("25");
  const refHash = createHash("sha256").update(`Logo design, 2 rounds of revisions #${invoiceId}`).digest();
  await submit(
    freelancer,
    call(vault, "create_invoice", [
      nativeToScVal(invoiceId, { type: "u64" }),
      new Address(token).toScVal(),
      nativeToScVal(amount, { type: "i128" }),
      nativeToScVal(0n, { type: "u64" }),
      nativeToScVal(refHash, { type: "bytes" }),
    ]),
  );
  const w = invoiceAddress(vault, invoiceId);
  console.log(`   invoice #${invoiceId} for ${fromStroops(amount)} XLM`);
  console.log(`   pay-in address ${green(w)}`);

  step(4, "Client pays the W address with a plain transfer: no memo, no call to the vault");
  const startLedger = (await server.getLatestLedger()).sequence;
  const t0 = performance.now();
  const paid = await submit(
    client,
    call(token, "transfer", [
      new Address(client.publicKey()).toScVal(),
      new Address(w).toScVal(),
      nativeToScVal(amount, { type: "i128" }),
    ]),
  );
  console.log(`   tx ${paid.hash}`);

  step(5, "Watch the chain for a transfer into the vault");
  let found: ReturnType<typeof parseTransfer> = null;
  while (!found) {
    const res = await server.getEvents({
      startLedger,
      filters: [{ type: "contract", contractIds: [token], topics: [["*", "*", new Address(vault).toScVal().toXDR("base64"), "*"]] }],
      limit: 20,
    });
    found = res.events.map(parseTransfer).find((t) => t && t.txHash === paid.hash) ?? null;
    if (!found) await new Promise((r) => setTimeout(r, 1000));
  }
  const seconds = ((performance.now() - t0) / 1000).toFixed(1);
  console.log(`   transfer of ${fromStroops(found.amount)} XLM to ${found.to.slice(0, 8)}... with to_muxed_id = ${bold(String(found.toMuxedId))}`);
  console.log(`   matched to invoice #${found.toMuxedId} ${green(`${seconds} s`)} after the client hit send`);

  step(6, "Freelancer records it; the contract checks the funds are really in the vault");
  await submit(
    freelancer,
    call(vault, "record_external", [
      nativeToScVal(found.toMuxedId!, { type: "u64" }),
      nativeToScVal(Buffer.from(paid.hash, "hex"), { type: "bytes" }),
    ]),
  );
  const inv = await read(freelancer.publicKey(), vault, "invoice", [nativeToScVal(invoiceId, { type: "u64" })]);
  const status = Array.isArray(inv.status) ? inv.status[0] : inv.status;
  console.log(`   invoice #${invoiceId}: ${green(bold(String(status)))}, settled in ledger ${inv.settled_ledger}`);
  console.log(`   payment ${expert("tx", paid.hash)}`);
}

main().catch((e) => {
  console.error("\nDemo failed:", e instanceof Error ? e.message : e);
  process.exit(1);
});
