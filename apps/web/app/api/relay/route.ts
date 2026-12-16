import { Address, Keypair, Operation, TransactionBuilder, rpc, xdr } from "@stellar/stellar-sdk";
import { authEntriesOf, sponsorAuthRefusal } from "@inlet/core";
import { NETWORK, FACTORY, VAULT_WASM_HASH, SMART_ACCOUNT } from "@/lib/config";

/**
 * Testnet fee sponsor for passkey wallets. A smart account has no sequence
 * number and holds no XLM, so this server wraps the wallet's signed call
 * (`{ func, auth }`, the shape smart-account-kit's relayer client sends) in a
 * transaction from its own testnet account, pays the fee, and submits it.
 *
 * It only pays for Inlet's own traffic: deploying a smart account of the
 * expected build, and calls on Inlet's factory, on vaults, and on smart
 * accounts of that build. It refuses any call that its own account would have
 * to authorize (source-account credentials, or its address as a party), and
 * any call that needs authorization the client did not sign. It refuses calls above a testnet-sized resource fee
 * and limits each client address to RATE_MAX requests per RATE_WINDOW_MS. It never signs for the
 * wallet: the authorization entries arrive already signed by the passkey or
 * the book's session key, and the network checks them.
 */
const MAX_RESOURCE_FEE = 10_000_000n; // 1 XLM, well above what Inlet's calls use
const RATE_MAX = 40;
const RATE_WINDOW_MS = 10 * 60 * 1000;
const server = new rpc.Server(NETWORK.rpcUrl);
const recent = new Map<string, number[]>();

function overLimit(ip: string): boolean {
  const now = Date.now();
  if (recent.size > 5000) {
    for (const [key, times] of recent) if (now - times[times.length - 1] >= RATE_WINDOW_MS) recent.delete(key);
  }
  const hits = (recent.get(ip) ?? []).filter((t) => now - t < RATE_WINDOW_MS);
  hits.push(now);
  recent.set(ip, hits);
  return hits.length > RATE_MAX;
}

/** The WASM hash a contract runs, or null if it is not a WASM contract. */
async function wasmOf(contract: string): Promise<string | null> {
  try {
    const entry = await server.getContractData(contract, xdr.ScVal.scvLedgerKeyContractInstance(), rpc.Durability.Persistent);
    const v = entry.val as unknown as { contractData: { val: { instance: { executable: { wasmHash?: { toXDR(f: "hex"): string } } } } } };
    return v.contractData.val.instance.executable.wasmHash?.toXDR("hex") ?? null;
  } catch {
    return null;
  }
}

/** Why Inlet will not pay for this call, or null if it will. */
async function refusal(func: xdr.HostFunction): Promise<string | null> {
  const f = func as unknown as {
    type: string;
    createContractV2?: { executable: { wasmHash?: { toXDR(f: "hex"): string } } };
    invokeContract?: { contractAddress: xdr.ScAddress };
  };
  if (f.type === "hostFunctionTypeCreateContractV2") {
    return f.createContractV2?.executable.wasmHash?.toXDR("hex") === SMART_ACCOUNT.wasmHash
      ? null
      : "Only Inlet passkey wallets can be deployed through this relayer.";
  }
  if (f.type === "hostFunctionTypeInvokeContract" && f.invokeContract) {
    const target = Address.fromScAddress(f.invokeContract.contractAddress).toString();
    if (target === FACTORY) return null;
    const wasm = await wasmOf(target);
    if (wasm === VAULT_WASM_HASH || wasm === SMART_ACCOUNT.wasmHash) return null;
    return "This relayer only pays for calls on Inlet's contracts.";
  }
  return "Only contract calls and contract deployments are relayed.";
}
let queue: Promise<unknown> = Promise.resolve();

const fail = (status: number, error: string, errorCode = "INVALID_PARAMS") =>
  Response.json({ success: false, error, errorCode }, { status });

/**
 * The sponsor account: INLET_SPONSOR_SECRET if set, otherwise a fresh testnet
 * account funded by Friendbot the first time this server relays, so a clone of
 * the repo can try passkeys with no setup.
 */
let sponsor: Promise<Keypair> | null = null;
function getSponsor(): Promise<Keypair> {
  sponsor ??= (async () => {
    const secret = process.env.INLET_SPONSOR_SECRET;
    if (secret) return Keypair.fromSecret(secret);
    const kp = Keypair.random();
    const r = await fetch(`${NETWORK.friendbotUrl}?addr=${kp.publicKey()}`);
    if (!r.ok) throw new Error("Friendbot did not fund the testnet sponsor.");
    return kp;
  })().catch((e) => {
    sponsor = null;
    throw e;
  });
  return sponsor;
}

export async function POST(req: Request) {
  let key: Keypair;
  try {
    key = await getSponsor();
  } catch {
    return fail(503, "The testnet fee sponsor is not available. Try again in a minute.", "UNAUTHORIZED");
  }

  const body = await req.json().catch(() => null);
  if (!body || typeof body.func !== "string" || !Array.isArray(body.auth)) {
    return fail(400, "Send { func, auth } as base64 XDR.");
  }
  let func: xdr.HostFunction;
  let auth: xdr.SorobanAuthorizationEntry[];
  try {
    func = xdr.HostFunction.fromXDR(body.func, "base64");
    auth = body.auth.map((a: string) => xdr.SorobanAuthorizationEntry.fromXDR(a, "base64"));
  } catch {
    return fail(400, "The call is not valid XDR.", "INVALID_XDR");
  }
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() || "local";
  if (overLimit(ip)) return fail(429, "Too many requests from this address. Wait a few minutes.", "POOL_CAPACITY");
  const why = (await refusal(func)) ?? sponsorAuthRefusal(auth, key.publicKey());
  if (why) return fail(403, why, "UNAUTHORIZED");

  // One transaction at a time from this server, so the sponsor's sequence numbers never collide.
  const job = queue.then(() => relay(key, func, auth));
  queue = job.catch(() => {});
  return job;
}

async function relay(sponsor: Keypair, func: xdr.HostFunction, auth: xdr.SorobanAuthorizationEntry[]) {
  const source = await server.getAccount(sponsor.publicKey());
  const tx = new TransactionBuilder(source, { fee: "1000000", networkPassphrase: NETWORK.passphrase })
    .addOperation(Operation.invokeHostFunction({ func, auth }))
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim)) return fail(400, sim.error.split("\n")[0], "SIMULATION_FAILED");
  if (BigInt(sim.minResourceFee) > MAX_RESOURCE_FEE) return fail(400, "This call costs more than the testnet sponsor allows.", "FEE_LIMIT_EXCEEDED");
  if (auth.length === 0 && (sim.result?.auth.length ?? 0) > 0) {
    return fail(403, "This call needs an authorization signed by the wallet.", "UNAUTHORIZED");
  }

  const ready = rpc.assembleTransaction(tx, sim).build();
  // Assembly can add simulated entries; check what will actually be signed.
  const late = sponsorAuthRefusal(authEntriesOf(ready), sponsor.publicKey());
  if (late) return fail(403, late, "UNAUTHORIZED");
  ready.sign(sponsor);
  const sent = await server.sendTransaction(ready);
  if (sent.status === "ERROR") return fail(400, "The network rejected the transaction.", "ONCHAIN_FAILED");

  for (let i = 0; i < 60; i++) {
    const res = await server.getTransaction(sent.hash);
    if (res.status === "SUCCESS") {
      return Response.json({ success: true, data: { hash: sent.hash, status: "confirmed", ledger: res.ledger } });
    }
    if (res.status === "FAILED") return fail(400, "The transaction failed on-chain.", "ONCHAIN_FAILED");
    await new Promise((r) => setTimeout(r, 800));
  }
  return fail(504, "The network did not confirm in time.", "ONCHAIN_FAILED");
}
