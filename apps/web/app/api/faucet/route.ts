import { Asset, Keypair, Operation, TransactionBuilder, Horizon } from "@stellar/stellar-sdk";
import { StrKey } from "@stellar/stellar-sdk";
import { NETWORK, TOKENS } from "@/lib/config";

/**
 * Testnet faucet for the test USDC that Inlet's demo uses. Sends 1,000 to an
 * account that already trusts the asset and holds less than 500 of it.
 */
export async function POST(req: Request) {
  const secret = process.env.INLET_USDC_ISSUER_SECRET;
  if (!secret) return Response.json({ error: "The faucet is not configured on this server." }, { status: 503 });

  const { address } = (await req.json().catch(() => null)) ?? {};
  if (typeof address !== "string" || !StrKey.isValidEd25519PublicKey(address)) {
    return Response.json({ error: "Send a testnet account address (G...)." }, { status: 400 });
  }
  const usdc = TOKENS.find((t) => t.code === "USDC")!;
  const horizon = new Horizon.Server(NETWORK.horizonUrl);
  let account;
  try {
    account = await horizon.loadAccount(address);
  } catch {
    return Response.json({ error: "That account does not exist on testnet yet." }, { status: 400 });
  }
  const line = account.balances.find(
    (b: any) => b.asset_code === usdc.code && b.asset_issuer === usdc.issuer,
  ) as { balance: string } | undefined;
  if (!line) return Response.json({ error: "Add test USDC to the account first (a trustline)." }, { status: 400 });
  if (Number(line.balance) >= 500) return Response.json({ ok: true, sent: "0", note: "Already has enough." });

  const issuer = Keypair.fromSecret(secret);
  const source = await horizon.loadAccount(issuer.publicKey());
  const tx = new TransactionBuilder(source, { fee: "10000", networkPassphrase: NETWORK.passphrase })
    .addOperation(Operation.payment({ destination: address, asset: new Asset(usdc.code, usdc.issuer!), amount: "1000" }))
    .setTimeout(60)
    .build();
  tx.sign(issuer);
  try {
    const res = await horizon.submitTransaction(tx);
    return Response.json({ ok: true, sent: "1000", hash: res.hash });
  } catch {
    return Response.json({ error: "The faucet payment failed. Try again." }, { status: 502 });
  }
}
