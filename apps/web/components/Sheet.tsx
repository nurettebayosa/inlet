"use client";
import { useEffect, useState } from "react";
import type { Invoice, InvoiceDoc } from "@inlet/core";
import { fromStroops, invoiceAddress } from "@inlet/core";
import { tokenBySac, NETWORK } from "@/lib/config";
import { Address } from "./Address";
import { Qr } from "./Qr";
import { Stamp } from "./Stamp";

export const invoiceNo = (id: bigint) => id.toString().padStart(4, "0");

export function money(amount: bigint, sac: string) {
  return `${fromStroops(amount, 2)} ${tokenBySac(sac)?.code ?? "tokens"}`;
}

/** The date a ledger closed, read from Horizon, as printed on the stamp. */
export function useLedgerDate(seq: number | undefined) {
  const [date, setDate] = useState<string>();
  useEffect(() => {
    if (!seq) return;
    fetch(`${NETWORK.horizonUrl}/ledgers/${seq}`)
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (j) =>
          j?.closed_at &&
          setDate(
            new Date(j.closed_at)
              .toLocaleDateString("en-GB", {
                day: "numeric",
                month: "short",
                year: "numeric",
                timeZone: "UTC", // the receipt and the explorer both show UTC
              })
              .toUpperCase(),
          ),
      )
      .catch(() => {});
  }, [seq]);
  return date;
}

export function dueText(due: bigint) {
  if (due === 0n) return "On receipt";
  return new Date(Number(due) * 1000).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

/**
 * One invoice drawn as a page torn from an invoice book. When the invoice is
 * paid the stamp lands on it; `landing` plays the stamp's one motion.
 */
export function Sheet({
  vault,
  invoice,
  doc,
  showPayin = true,
  landing = false,
  tokenCode,
  children,
}: {
  vault: string;
  invoice: Invoice;
  /** The token's code when the page has looked it up (tokens outside Inlet's list). */
  tokenCode?: string;
  doc: InvoiceDoc | null;
  showPayin?: boolean;
  landing?: boolean;
  children?: React.ReactNode;
}) {
  const w = invoiceAddress(vault, invoice.id);
  const paidAt = useLedgerDate(invoice.settledLedger || undefined);
  const paid = invoice.status === "Paid" || invoice.status === "PaidExternal";
  const code = tokenCode ?? tokenBySac(invoice.token)?.code ?? "tokens";
  return (
    <article
      className={`sheet${landing ? " thud" : ""}`}
      aria-label={`Invoice ${invoiceNo(invoice.id)}`}
    >
      <header className="sheet-head">
        <h2 className="sheet-no">
          <small>Invoice</small>
          No. {invoiceNo(invoice.id)}
        </h2>
        <div className="sheet-meta">
          <p className="muted" style={{ fontSize: "var(--t-sm)" }}>
            Due
          </p>
          <p style={{ fontWeight: 700 }}>{dueText(invoice.due)}</p>
        </div>
      </header>

      <dl className="parties">
        <div>
          <dt>From</dt>
          <dd>
            {doc?.from ?? <span className="muted">Not in this link</span>}
          </dd>
        </div>
        <div>
          <dt>Bill to</dt>
          <dd>{doc?.to ?? <span className="muted">Not in this link</span>}</dd>
        </div>
      </dl>

      {/* The stamp lands over the work lines, as it would on paper, and never over the total. */}
      <div className={`stamp-zone${paid ? " paid" : ""}`}>
        {paid && (
          <Stamp
            landing={landing}
            date={paidAt}
            ledger={invoice.settledLedger || undefined}
          />
        )}
        {doc && doc.items.length > 0 && (
          <table className="lines">
            <thead>
              <tr>
                <th scope="col">Work</th>
                <th scope="col" className="amt">
                  {code}
                </th>
              </tr>
            </thead>
            <tbody>
              {doc.items.map((it, i) => (
                <tr key={i}>
                  <td>{it.what}</td>
                  <td className="amt">{it.amount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="total">
        <span>Total</span>
        <span className="amount">{`${fromStroops(invoice.amount, 2)} ${code}`}</span>
      </div>

      {doc?.note && <p style={{ marginBottom: "var(--s5)" }}>{doc.note}</p>}

      {showPayin && !paid && invoice.status === "Open" && (
        <section className="payin" aria-label="Pay-in address">
          <div>
            <p className="payin-label">
              Pay to this address. It belongs to this invoice only, so no memo
              is needed.
            </p>
            <Address value={w} />
          </div>
          <Qr
            value={w}
            label={`QR code of the pay-in address for invoice ${invoiceNo(invoice.id)}`}
          />
        </section>
      )}

      {children}
    </article>
  );
}
