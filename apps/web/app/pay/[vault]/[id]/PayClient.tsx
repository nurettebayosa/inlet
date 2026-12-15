"use client";
import { useEffect, useRef, useState } from "react";
import { StrKey } from "@stellar/stellar-sdk";
import { decodeDoc, docHash, fromStroops, invoiceAddress, type Invoice, type InvoiceDoc } from "@inlet/core";
import { NETWORK, tokenBySac } from "@/lib/config";
import { deviceSigner, freighterSigner } from "@/lib/signers";
import { latestLedger, watch, type Signer } from "@/lib/chain";
import { ensureAccount, ensureToken, isInletVault, loadInvoice, payThroughVault, payToAddress } from "@/lib/flows";
import { Sheet, invoiceNo, money } from "@/components/Sheet";
import { TopBar } from "@/components/TopBar";
import { Alert, Shield, Wallet, External } from "@/components/icons";

type Verify = "match" | "mismatch" | "none";

export function PayClient({
  vault,
  id,
  d,
  via = "here",
}: {
  vault: string;
  id: string;
  d: string | null;
  /** Which tab opens first; /try opens on the plain transfer to the W address. */
  via?: "here" | "anywhere";
}) {
  const [invoice, setInvoice] = useState<Invoice | null>(null);
  const [doc] = useState<InvoiceDoc | null>(() => (d ? decodeDoc(d) : null));
  const [verify, setVerify] = useState<Verify>("none");
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [arrived, setArrived] = useState<string | null>(null);
  const [landing, setLanding] = useState(false);
  const [mode, setMode] = useState<"here" | "anywhere">(via);
  const invRef = useRef<Invoice | null>(null);
  invRef.current = invoice;

  const valid = StrKey.isValidContract(vault) && /^\d{1,20}$/.test(id);
  const invoiceId = valid ? BigInt(id) : 0n;

  useEffect(() => {
    if (!valid) {
      setProblem("This link is not a valid Inlet pay link. Ask the sender for a new one.");
      return;
    }
    Promise.all([isInletVault(vault), loadInvoice(vault, invoiceId).catch(() => null)])
      .then(([ok, inv]) => {
        if (!ok) throw new Error("not-inlet");
        if (!inv) throw new Error("no-invoice");
        return inv;
      })
      .then(async (inv) => {
        setInvoice(inv);
        if (doc) setVerify((await docHash(doc)) === inv.refHash ? "match" : "mismatch");
        else if (d) setVerify("mismatch");
      })
      .catch((e) =>
        setProblem(
          e instanceof Error && e.message === "not-inlet"
            ? "This link does not point to an invoice book made by Inlet. Do not pay it. Ask the sender for a link from their Inlet book."
            : "No invoice with this number exists in that vault. Check the link with the sender.",
        ),
      );
  }, [vault, id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Watch for this invoice being paid, by whatever route.
  useEffect(() => {
    if (!invoice || invoice.status !== "Open") return;
    let stop = () => {};
    latestLedger().then((now) => {
      stop = watch(
        { vault, tokens: [invoice.token], fromLedger: Math.max(1, now - 2000) },
        {
          transfer: (t) => {
            if (t.toMuxedId === invoiceId && t.amount >= invoice.amount) setArrived(t.txHash);
          },
          vault: async (e) => {
            if (e.kind === "invoice_paid" && e.id === invoiceId) {
              setInvoice(await loadInvoice(vault, invoiceId));
              setLanding(true);
            }
          },
        },
      );
    });
    return () => stop();
  }, [invoice?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  async function pay(how: "freighter" | "test", route: "vault" | "address") {
    if (!invoice) return;
    setError("");
    try {
      let signer: Signer | null;
      if (how === "freighter") {
        setBusy("Waiting for Freighter");
        signer = await freighterSigner();
        if (!signer) throw new Error("Freighter is not installed or did not share an account. You can use a test account instead.");
      } else {
        signer = deviceSigner("client");
        await ensureAccount(signer, setBusy);
      }
      await ensureToken(signer, invoice.token, setBusy);
      setBusy(route === "vault" ? "Paying through the invoice contract" : "Sending to the invoice address");
      const res = route === "vault" ? await payThroughVault(signer, vault, invoice) : await payToAddress(signer, vault, invoice);
      if (route === "vault") {
        setInvoice(await loadInvoice(vault, invoiceId));
        setLanding(true);
      } else {
        setArrived(res.hash);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  if (problem) {
    return (
      <>
        <TopBar />
        <main className="pay">
          <div className="banner bad" role="alert">
            <Alert />
            <p>{problem}</p>
          </div>
        </main>
      </>
    );
  }

  const paid = invoice && (invoice.status === "Paid" || invoice.status === "PaidExternal");
  const w = valid ? invoiceAddress(vault, invoiceId) : "";
  const code = invoice ? tokenBySac(invoice.token)?.code ?? "tokens" : "";
  // Only tokens Inlet knows can be paid from this page. An unknown "token" is a contract that
  // would run inside the payer's signed call and could ask for more than this invoice.
  const knownToken = !invoice || !!tokenBySac(invoice.token);

  return (
    <>
      <TopBar />
      <main className="pay">
        <div className="pay-sheet">
          {invoice ? (
            <Sheet vault={vault} invoice={invoice} doc={doc} showPayin={mode === "anywhere"} landing={landing} />
          ) : (
            <div className="sheet" aria-busy="true">
              <div className="skeleton" style={{ height: 40, width: "40%" }} />
              <div className="skeleton" style={{ height: 120, marginTop: 24 }} />
            </div>
          )}
        </div>

        <aside className="pay-panel" aria-label="Payment">
          {verify === "match" && (
            <div className="banner ok">
              <Shield />
              <p>The invoice text matches the fingerprint the sender registered on Stellar.</p>
            </div>
          )}
          {verify === "mismatch" && (
            <div className="banner bad" role="alert">
              <Alert />
              <div>
                <p>
                  <strong>This invoice text was changed after it was issued.</strong>
                </p>
                <p>The amount below comes from the contract and is correct, but check the details with the sender before paying.</p>
              </div>
            </div>
          )}

          {invoice && paid && (
            <div className="panel">
              <h1 className="pay-title">Paid. Thank you.</h1>
              <p className="muted">
                {money(invoice.amount, invoice.token)} reached the freelancer's vault and the invoice closed itself.
              </p>
              <a className="btn" href={`/r/${vault}/${id}${d ? `?d=${d}` : ""}`}>
                <External /> View the receipt
              </a>
            </div>
          )}

          {invoice && invoice.status === "Open" && arrived && (
            <div className="panel">
              <h1 className="pay-title">Payment received</h1>
              <p className="muted">
                Your transfer reached the invoice address. The freelancer's book records it the moment they are online.
              </p>
              <a className="btn quiet" href={`${NETWORK.explorer}/tx/${arrived}`} target="_blank" rel="noreferrer">
                <External /> See your payment
              </a>
            </div>
          )}

          {invoice && invoice.status === "Open" && !knownToken && (
            <div className="banner bad" role="alert">
              <Alert />
              <div>
                <p>
                  <strong>This invoice asks for a token Inlet does not recognise.</strong>
                </p>
                <p>Paying it would run that token's own code with your signature, so this page will not do it. Ask the sender to bill you in USDC.</p>
              </div>
            </div>
          )}

          {invoice && invoice.status === "Open" && !arrived && knownToken && (
            <div className="panel">
              <h1 className="pay-title">
                Pay {fromStroops(invoice.amount, 2)} {code}
              </h1>
              <div className="tabs" role="tablist" aria-label="How to pay">
                <button role="tab" aria-selected={mode === "here"} className="tab" onClick={() => setMode("here")}>
                  Pay here
                </button>
                <button role="tab" aria-selected={mode === "anywhere"} className="tab" onClick={() => setMode("anywhere")}>
                  From another wallet
                </button>
              </div>

              {mode === "here" ? (
                <div className="pay-options" role="tabpanel">
                  <button className="btn" disabled={!!busy} onClick={() => pay("freighter", "vault")}>
                    <Wallet /> Pay with Freighter
                  </button>
                  <button className="btn quiet" disabled={!!busy} onClick={() => pay("test", "vault")}>
                    Pay with a test account
                  </button>
                  <p className="hint">The contract takes the payment and closes the invoice in the same step.</p>
                </div>
              ) : (
                <div className="pay-options" role="tabpanel">
                  <p>
                    Send exactly <strong>{fromStroops(invoice.amount, 2)} {code}</strong> to the address on the invoice. It belongs to this
                    invoice only, so you do not need a memo. Your wallet must accept addresses that start with W; Freighter does from version 5.52.
                  </p>
                  <button className="btn quiet" disabled={!!busy} onClick={() => pay("test", "address")}>
                    Try it with a test account
                  </button>
                  <p className="hint">The test account sends a plain token transfer to {w.slice(0, 6)}…{w.slice(-6)}, the way an exchange withdrawal would.</p>
                </div>
              )}

              {busy && (
                <p className="muted" role="status" style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <span className="spinner" /> {busy}
                </p>
              )}
              {error && (
                <div className="banner bad" role="alert">
                  <Alert />
                  <p>{error}</p>
                </div>
              )}
              <p className="hint">Testnet preview. Test accounts and test USDC have no value.</p>
            </div>
          )}

          {invoice && (invoice.status === "Cancelled" || invoice.status === "Refunded") && (
            <div className="panel">
              <h1 className="pay-title">This invoice is {invoice.status.toLowerCase()}</h1>
              <p className="muted">Do not pay it. Ask the sender for a new invoice if you still owe them.</p>
            </div>
          )}
          {invoice && <p className="hint">Invoice No. {invoiceNo(invoice.id)}, vault {vault.slice(0, 6)}…{vault.slice(-6)}</p>}
        </aside>
      </main>
    </>
  );
}
