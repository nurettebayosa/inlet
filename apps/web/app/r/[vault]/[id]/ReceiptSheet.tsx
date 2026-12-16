"use client";
import { decodeDoc, type Invoice } from "@inlet/core";
import { Sheet } from "@/components/Sheet";

/** Client wrapper so the sheet (and its stamp) render from a serialisable invoice. */
export function ReceiptSheet({
  vault,
  invoice,
  d,
  tokenCode,
}: {
  vault: string;
  invoice: Omit<Invoice, "id" | "amount" | "due"> & { id: string; amount: string; due: string };
  d: string | null;
  tokenCode: string;
}) {
  const inv: Invoice = { ...invoice, id: BigInt(invoice.id), amount: BigInt(invoice.amount), due: BigInt(invoice.due) };
  return <Sheet vault={vault} invoice={inv} doc={d ? decodeDoc(d) : null} showPayin={false} tokenCode={tokenCode} />;
}
