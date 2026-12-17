import { createHash } from "node:crypto";
import { Keypair, StrKey, TransactionBuilder } from "@stellar/stellar-sdk";
import { fillBirths, type Birth, type LookupResponse } from "@inlet/core";
import { NETWORK } from "@/lib/config";

/**
 * The Smart Account Kit's wallet indexer, passed through from Mercury, with one repair:
 * a wallet whose birth Mercury did not record gets it from the fee sponsor's history on
 * Horizon (see packages/core/src/birth.ts). The kit verifies every birth claim itself.
 */
const MERCURY = "https://testnet.mercurydata.app/rest/smart-account-indexer";
// smart-account-kit 0.11.1 deploys every wallet from this key: Keypair.fromRawEd25519Seed(sha256("openzeppelin-smart-account-kit")).
const KIT_DEPLOYER = Keypair.fromRawEd25519Seed(createHash("sha256").update("openzeppelin-smart-account-kit").digest()).publicKey();
const MAX_PAGES = 15; // 3,000 sponsor operations

const HEX64 = /^[0-9a-f]{64}$/;
function allowed(p: string[]): boolean {
  if (p[0] !== "api") return false;
  if (p.length === 2 && p[1] === "stats") return true;
  if (p.length === 3 && p[1] === "lookup") return HEX64.test(p[2]) || /^[0-9a-f]{2,512}$/.test(p[2]);
  if (p.length === 4 && p[1] === "lookup" && p[2] === "address") return StrKey.isValidEd25519PublicKey(p[3]) || StrKey.isValidContract(p[3]);
  if (p.length === 3 && p[1] === "contract") return StrKey.isValidContract(p[2]);
  return false;
}

const births = new Map<string, Birth>();

/** The sponsor's CreateContractV2 from the kit deployer with salt sha256(credential id), if it is in the last MAX_PAGES pages. */
async function findBirth(credentialId: string): Promise<Birth | null> {
  const known = births.get(credentialId);
  if (known) return known;
  const secret = process.env.INLET_SPONSOR_SECRET;
  if (!secret) return null; // a Friendbot sponsor lives only as long as this server process
  const sponsor = Keypair.fromSecret(secret).publicKey();
  const salt = BigInt("0x" + createHash("sha256").update(Buffer.from(credentialId, "hex")).digest("hex")).toString();
  let url: string | null = `${NETWORK.horizonUrl}/accounts/${sponsor}/operations?order=desc&limit=200`;
  for (let page = 0; url && page < MAX_PAGES; page++) {
    const res: Response = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const body = (await res.json()) as {
      _embedded: { records: Array<{ type: string; function?: string; address?: string; salt?: string; transaction_hash: string; transaction_successful: boolean }> };
      _links: { next?: { href: string } };
    };
    const recs = body._embedded.records;
    const op = recs.find(
      (r) =>
        r.type === "invoke_host_function" &&
        r.transaction_successful &&
        r.function === "HostFunctionTypeHostFunctionTypeCreateContractV2" &&
        r.address === KIT_DEPLOYER &&
        r.salt === salt,
    );
    if (op) {
      const t = await fetch(`${NETWORK.horizonUrl}/transactions/${op.transaction_hash}`, { signal: AbortSignal.timeout(8000) });
      if (!t.ok) return null;
      const tx = (await t.json()) as { ledger: number; envelope_xdr: string };
      const parsed = TransactionBuilder.fromXDR(tx.envelope_xdr, NETWORK.passphrase) as unknown as {
        operations: Array<{ type: string; func?: { type?: string; createContractV2?: { executable: { wasmHash?: { toXDR(f: "hex"): string } } } } }>;
      };
      const wasm = parsed.operations
        .map((o) => o.func?.createContractV2?.executable.wasmHash?.toXDR("hex"))
        .find((h): h is string => !!h);
      if (!wasm) return null;
      const b = { txHash: op.transaction_hash, ledger: tx.ledger, wasmHash: wasm };
      births.set(credentialId, b);
      return b;
    }
    url = recs.length === 200 ? (body._links.next?.href ?? null) : null;
  }
  return null;
}

export async function GET(_req: Request, ctx: { params: Promise<{ path: string[] }> }) {
  const path = (await ctx.params).path;
  if (!allowed(path)) return Response.json({ error: "Not an indexer path." }, { status: 404 });
  const upstream = await fetch(`${MERCURY}/${path.join("/")}`, { signal: AbortSignal.timeout(9000) }).catch(() => null);
  if (!upstream) return Response.json({ error: "The wallet indexer did not answer." }, { status: 502 });
  if (!upstream.ok || !(path[1] === "lookup" && path.length === 3)) {
    return new Response(upstream.body, { status: upstream.status, headers: { "content-type": upstream.headers.get("content-type") ?? "application/json" } });
  }
  const credentialId = path[2];
  const body = (await upstream.json()) as LookupResponse;
  const fixed = await fillBirths(body, () => findBirth(credentialId)).catch(() => body);
  return Response.json(fixed, { headers: { "cache-control": "no-store" } });
}
