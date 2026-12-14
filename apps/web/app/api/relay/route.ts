import { Keypair, Operation, TransactionBuilder, rpc, xdr } from "@stellar/stellar-sdk";
import { NETWORK } from "@/lib/config";

/**
 * Testnet fee sponsor for passkey wallets. A smart account has no sequence
 * number and holds no XLM, so this server wraps the wallet's signed call
 * (`{ func, auth }`, the shape smart-account-kit's relayer client sends) in a
 * transaction from its own testnet account, pays the fee, and submits it.
 *
 * It only relays contract calls and contract deployments, and refuses any
 * whose resource fee is above a testnet-sized cap. It never signs for the
 * wallet: the authorization entries arrive already signed by the passkey or
 * the book's session key, and the network checks them.
 */
const MAX_RESOURCE_FEE = 50_000_000n; // 5 XLM, far above what Inlet's calls use
const server = new rpc.Server(NETWORK.rpcUrl);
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
  const kind = (func as unknown as { type: string }).type;
  if (kind !== "hostFunctionTypeInvokeContract" && kind !== "hostFunctionTypeCreateContractV2") {
    return fail(400, "Only contract calls and contract deployments are relayed.");
  }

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

  const ready = rpc.assembleTransaction(tx, sim).build();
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
