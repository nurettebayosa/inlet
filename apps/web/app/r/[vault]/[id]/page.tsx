import { Asset, Operation, StrKey, scValToNative, Address } from "@stellar/stellar-sdk";
import { decodeDoc, decodeInvoice, docHash, fromStroops, parseTransfer, vaultOps, factoryOps, invoiceAddress, type Invoice } from "@inlet/core";
import { read, server } from "@/lib/chain";
import { NETWORK, FACTORY, tokenBySac } from "@/lib/config";
import { TopBar } from "@/components/TopBar";
import { ReceiptSheet } from "./ReceiptSheet";
import { Alert, Shield, External } from "@/components/icons";

export const dynamic = "force-dynamic";
export const metadata = { title: "Receipt | Inlet" };

async function ledgerTime(seq: number) {
  const r = await fetch(`${NETWORK.horizonUrl}/ledgers/${seq}`, { cache: "no-store" });
  if (!r.ok) return null;
  return (await r.json()).closed_at as string;
}

/**
 * Only vaults made by Inlet's factory get a receipt. Any contract can answer
 * `invoice()` with "Paid"; the factory's record of the owner's vault cannot be faked.
 * Returns the owner when the vault is Inlet's, otherwise null.
 */
async function inletOwner(vault: string): Promise<string | null> {
  try {
    const owner = scValToNative(await read(vaultOps.owner(vault))) as string;
    return scValToNative(await read(factoryOps.vaultOf(FACTORY, owner))) === vault ? owner : null;
  } catch {
    return null;
  }
}

/** For an invoice paid through the vault, find the transaction from the contract's own event. */
async function paidTx(vault: string, inv: Invoice): Promise<string | null> {
  if (inv.externalTx) return inv.externalTx;
  try {
    const res = await server.getEvents({
      startLedger: inv.settledLedger,
      endLedger: inv.settledLedger + 1,
      filters: [{ type: "contract", contractIds: [vault] }],
      limit: 50,
    });
    const hit = res.events.find((e) => {
      const name = scValToNative(e.topic[0]);
      return name === "invoice_paid" && BigInt(scValToNative(e.topic[1])) === inv.id;
    });
    return hit?.txHash ?? null;
  } catch {
    return null; // older than the RPC's event window; the contract state still proves payment
  }
}

/**
 * The token's code. Inlet's own tokens come from config. Any other token is
 * named only if it is the Stellar Asset Contract of a classic asset (its
 * contract id is derived from the code and issuer it reports), so a contract
 * that merely calls itself "USDC" is not shown as USDC.
 */
async function tokenLabel(sac: string): Promise<{ code: string; issuer: string | null }> {
  const known = tokenBySac(sac);
  if (known) return { code: known.code, issuer: known.issuer };
  try {
    const name = scValToNative(await read(Operation.invokeContractFunction({ contract: sac, function: "name", args: [] })));
    if (name === "native") return new Asset("XLM").contractId(NETWORK.passphrase) === sac ? { code: "XLM", issuer: null } : { code: "tokens", issuer: null };
    const [code, issuer] = String(name).split(":");
    if (code && issuer && new Asset(code, issuer).contractId(NETWORK.passphrase) === sac) return { code, issuer };
  } catch {
    // not a token contract, or not reachable: fall through
  }
  return { code: "tokens", issuer: null };
}

type PaymentCheck = "verified" | "mismatch" | "unavailable";

/**
 * For an invoice paid by a plain transfer, the vault only stores the hash the
 * owner gave when recording it. Check that this transaction really moved at
 * least the invoice amount of its token to the invoice's own W address.
 */
async function checkExternal(vault: string, inv: Invoice): Promise<PaymentCheck> {
  if (!inv.externalTx) return "unavailable";
  try {
    const tx = await server.getTransaction(inv.externalTx);
    if (tx.status === "NOT_FOUND") return "unavailable"; // older than the RPC's window
    if (tx.status !== "SUCCESS") return "mismatch";
    const toVault = new Address(vault).toScVal().toXDR("base64");
    const res = await server.getEvents({
      startLedger: tx.ledger,
      endLedger: tx.ledger + 1,
      filters: [{ type: "contract", contractIds: [inv.token], topics: [["*", "*", toVault, "*"]] }],
      limit: 100,
    });
    const ok = res.events.some((e) => {
      if (e.txHash !== inv.externalTx) return false;
      const t = parseTransfer({ ...e, contractId: e.contractId?.toString() } as Parameters<typeof parseTransfer>[0]);
      return !!t && t.token === inv.token && t.to === vault && t.toMuxedId === inv.id && t.amount >= inv.amount;
    });
    return ok ? "verified" : "mismatch";
  } catch {
    return "unavailable";
  }
}

export default async function Receipt({
  params,
  searchParams,
}: {
  params: Promise<{ vault: string; id: string }>;
  searchParams: Promise<{ d?: string }>;
}) {
  const { vault, id } = await params;
  const { d } = await searchParams;
  const valid = StrKey.isValidContract(vault) && /^\d{1,20}$/.test(id);
  let invoice: Invoice | null = null;
  const [owner, raw] = valid
    ? await Promise.all([inletOwner(vault), read(vaultOps.invoice(vault, BigInt(id))).catch(() => null)])
    : [null, null];
  const fromInlet = owner !== null;
  if (fromInlet && raw) {
    try {
      invoice = decodeInvoice(BigInt(id), scValToNative(raw));
    } catch {
      invoice = null;
    }
  }
  if (!invoice) {
    return (
      <>
        <TopBar />
        <main className="pay">
          <h1 className="pay-title">No receipt here</h1>
          <div className="banner bad" role="alert">
            <Alert />
            <p>
              {valid && !fromInlet
                ? "This address is not an invoice book made by Inlet, so Inlet will not show a receipt for it."
                : "No invoice with this number exists in that vault, so there is no receipt to show."}
            </p>
          </div>
        </main>
      </>
    );
  }

  const doc = d ? decodeDoc(d) : null;
  const textMatches = doc ? (await docHash(doc)) === invoice.refHash : null;
  const paid = invoice.status === "Paid" || invoice.status === "PaidExternal";
  const [closedAt, tx, token, check] = await Promise.all([
    paid ? ledgerTime(invoice.settledLedger) : null,
    paid ? paidTx(vault, invoice) : null,
    tokenLabel(invoice.token),
    invoice.status === "PaidExternal" ? checkExternal(vault, invoice) : Promise.resolve<PaymentCheck | null>(null),
  ]);
  const code = token.code;
  const amount = `${fromStroops(invoice.amount, 2)} ${code}`;

  return (
    <>
      <TopBar />
      <main className="pay receipt">
        <div className="pay-sheet">
          <ReceiptSheet
            vault={vault}
            invoice={{ ...invoice, id: invoice.id.toString(), amount: invoice.amount.toString(), due: invoice.due.toString() }}
            d={d ?? null}
            tokenCode={code}
          />
        </div>
        <aside className="pay-panel">
          {check === "mismatch" ? (
            <div className="banner bad" role="alert">
              <Alert />
              <p>
                The vault records this invoice as paid to its address, but the payment transaction it names does not show {amount} reaching that
                address. Do not treat this page as a receipt.
              </p>
            </div>
          ) : paid ? (
            <div className="banner ok">
              <Shield />
              <p>
                Paid, as recorded by the vault contract on Stellar testnet
                {closedAt ? ` on ${new Date(closedAt).toUTCString().replace(" GMT", " UTC")}` : ""}.
              </p>
            </div>
          ) : (
            <div className="banner warn" role="alert">
              <Alert />
              <p>This invoice is {invoice.status === "Open" ? "not paid yet" : invoice.status.toLowerCase()}. This page is not a receipt.</p>
            </div>
          )}
          {textMatches === false && (
            <div className="banner bad" role="alert">
              <Alert />
              <p>The invoice text in this link differs from what was registered. Trust the amounts and dates below, not the text.</p>
            </div>
          )}
          <div className="panel">
            <h1 className="pay-title">Check it yourself</h1>
            <dl className="facts">
              <dt>Amount</dt>
              <dd>{amount}</dd>
              {token.issuer && !tokenBySac(invoice.token) && (
                <>
                  <dt>Token issuer</dt>
                  <dd className="mono small">{token.issuer}</dd>
                </>
              )}
              <dt>Status in the contract</dt>
              <dd>{invoice.status === "PaidExternal" ? "Paid to the invoice address" : invoice.status === "Paid" ? "Paid through the contract" : invoice.status}</dd>
              {invoice.payer && (
                <>
                  <dt>Paid by</dt>
                  <dd className="mono">{invoice.payer}</dd>
                </>
              )}
              {check && (
                <>
                  <dt>Payment check</dt>
                  <dd>
                    {check === "verified"
                      ? `Verified on-chain: this transaction sent ${amount} to this invoice's address.`
                      : check === "mismatch"
                        ? "Failed: the transaction does not show this payment."
                        : "Not checkable here: the transaction is older than the RPC's event window (about 7 days)."}
                  </dd>
                </>
              )}
              {tx && (
                <>
                  <dt>Payment transaction</dt>
                  <dd>
                    <a className="mono" href={`${NETWORK.explorer}/tx/${tx}`} target="_blank" rel="noreferrer">
                      {tx.slice(0, 12)}…{tx.slice(-6)}
                    </a>
                  </dd>
                </>
              )}
              {paid && (
                <>
                  <dt>Settled in ledger</dt>
                  <dd>{invoice.settledLedger}</dd>
                </>
              )}
              <dt>Pay-in address</dt>
              <dd className="mono small">{invoiceAddress(vault, invoice.id)}</dd>
              <dt>Vault contract</dt>
              <dd>
                <a className="mono small" href={`${NETWORK.explorer}/contract/${vault}`} target="_blank" rel="noreferrer">
                  {vault}
                </a>
              </dd>
              <dt>Vault owner</dt>
              <dd className="mono small">{owner}</dd>
              {textMatches === true && (
                <>
                  <dt>Invoice text</dt>
                  <dd>Matches its on-chain fingerprint</dd>
                </>
              )}
            </dl>
            <p className="hint">Read the same record from a terminal:</p>
            <pre className="cmd">
              stellar contract invoke --network testnet --send=no --id {vault} -- invoice --id {invoice.id.toString()}
            </pre>
          </div>
        </aside>
      </main>
    </>
  );
}
