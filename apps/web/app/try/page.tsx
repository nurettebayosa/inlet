"use client";
import { useState } from "react";
import { docHash, encodeDoc, toStroops, type InvoiceDoc } from "@inlet/core";
import { TOKENS } from "@/lib/config";
import { deviceSigner } from "@/lib/signers";
import { ensureAccount, ensureToken, findVault, createVault, createInvoice } from "@/lib/flows";
import { saveDoc } from "@/lib/store";
import { TopBar } from "@/components/TopBar";
import { Alert } from "@/components/icons";

const SAMPLE: InvoiceDoc = {
  v: 1,
  from: "Rina Santoso, illustrator",
  to: "Northwind Studio GmbH",
  items: [
    { what: "Cover illustration, final artwork", amount: "180.00" },
    { what: "Two rounds of revisions", amount: "45.00" },
  ],
  note: "Sample invoice made by the Inlet try-out page.",
};

/**
 * Both sides of one payment on one screen: the client's pay page on the left,
 * the freelancer's invoice book on the right, so the stamp is seen landing.
 */
export default function Try() {
  const [step, setStep] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [frames, setFrames] = useState<{ pay: string; book: string } | null>(null);

  async function start() {
    setError("");
    try {
      const me = deviceSigner("freelancer");
      const client = deviceSigner("client");
      // Get the client's test account and test USDC ready alongside, so paying is one step.
      const clientReady = ensureAccount(client).then(() => ensureToken(client, TOKENS[0].sac));
      await ensureAccount(me, setStep);
      setStep("Finding your invoice book");
      let vault = await findVault(me.address);
      if (!vault) {
        setStep("Creating an invoice book on Stellar");
        vault = await createVault(me);
      }
      setStep("Writing a sample invoice");
      const usdc = TOKENS[0];
      const amount = SAMPLE.items.reduce((s, i) => s + toStroops(i.amount), 0n);
      const { id } = await createInvoice(me, vault, { token: usdc.sac, amount, due: 0n, refHash: await docHash(SAMPLE) });
      saveDoc(vault, id, SAMPLE);
      setStep("Giving the client test USDC");
      await clientReady;
      setFrames({
        pay: `/pay/${vault}/${id}?d=${encodeDoc(SAMPLE)}&embed=1`,
        book: `/book?focus=${id}&embed=1`,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setStep(null);
    }
  }

  if (frames) {
    return (
      <div className="try-split">
        <section aria-label="Client">
          <p className="try-label">The client</p>
          <iframe src={frames.pay} title="Client pay page" />
        </section>
        <section aria-label="Freelancer">
          <p className="try-label">The freelancer</p>
          <iframe src={frames.book} title="Freelancer invoice book" />
        </section>
      </div>
    );
  }

  return (
    <>
      <TopBar />
      <main className="setup">
        <div className="panel setup-card">
          <h1>Watch an invoice pay itself</h1>
          <p>
            This opens both sides of one payment side by side: the client's pay page and the freelancer's invoice book. Pay on the left
            and watch the invoice on the right get stamped.
          </p>
          <p className="hint">Testnet. It creates test accounts in this browser and a sample invoice for 225.00 test USDC. About 15 seconds.</p>
          {step ? (
            <p className="muted" role="status" style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <span className="spinner" /> {step}
            </p>
          ) : (
            <button className="btn" onClick={start}>
              Set up both sides
            </button>
          )}
          {error && (
            <div className="banner bad" role="alert">
              <Alert />
              <p>{error}</p>
            </div>
          )}
        </div>
      </main>
    </>
  );
}
