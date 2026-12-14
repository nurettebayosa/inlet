import { StrKey, scValToNative, Address } from "@stellar/stellar-sdk";
import { decodeDoc, decodeInvoice, docHash, vaultOps, factoryOps, invoiceAddress, type Invoice } from "@inlet/core";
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
  const [closedAt, tx] = paid ? await Promise.all([ledgerTime(invoice.settledLedger), paidTx(vault, invoice)]) : [null, null];
  const code = tokenBySac(invoice.token)?.code ?? "tokens";

  return (
    <>
      <TopBar />
      <main className="pay receipt">
        <div className="pay-sheet">
          <ReceiptSheet vault={vault} invoice={{ ...invoice, id: invoice.id.toString(), amount: invoice.amount.toString(), due: invoice.due.toString() }} d={d ?? null} />
        </div>
        <aside className="pay-panel">
          {paid ? (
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
              <dd>
                {(Number(invoice.amount) / 1e7).toFixed(2)} {code}
              </dd>
              <dt>Status in the contract</dt>
              <dd>{invoice.status === "PaidExternal" ? "Paid to the invoice address" : invoice.status === "Paid" ? "Paid through the contract" : invoice.status}</dd>
              {invoice.payer && (
                <>
                  <dt>Paid by</dt>
                  <dd className="mono">{invoice.payer}</dd>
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
