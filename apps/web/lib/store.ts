"use client";
import type { InvoiceDoc } from "@inlet/core";

/** The freelancer's copy of each invoice's text, kept on this device by vault and id. */
const key = (vault: string) => `inlet:docs:${vault}`;

export function loadDocs(vault: string): Record<string, InvoiceDoc> {
  try {
    return JSON.parse(localStorage.getItem(key(vault)) ?? "{}");
  } catch {
    return {};
  }
}

export function saveDoc(vault: string, id: bigint, doc: InvoiceDoc) {
  const all = loadDocs(vault);
  all[id.toString()] = doc;
  localStorage.setItem(key(vault), JSON.stringify(all));
}
