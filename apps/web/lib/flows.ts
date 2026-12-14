"use client";
import { scValToNative, Address } from "@stellar/stellar-sdk";
import { factoryOps, vaultOps, transferToInvoice, decodeInvoice, decodeInvoicePage, type Invoice } from "@inlet/core";
import { FACTORY, TOKENS } from "./config";
import { accountExists, balances, friendbot, read, readNative, send, trustOp, ChainError, type Signer } from "./chain";

export async function ensureAccount(signer: Signer, onStep?: (s: string) => void) {
  if (signer.kind === "passkey") return; // a smart account is a contract; the relayer pays its fees
  if (await accountExists(signer.address)) return;
  if (signer.kind !== "device") throw new ChainError("This wallet's account does not exist on testnet yet. Fund it with Friendbot first.");
  onStep?.("Funding a test account with Friendbot");
  await friendbot(signer.address);
}

/** Adds a trustline for `tokenSac` if the account lacks one, without touching the faucet. */
export async function ensureTrustline(signer: Signer, tokenSac: string, onStep?: (s: string) => void) {
  const token = TOKENS.find((t) => t.sac === tokenSac);
  if (!token?.issuer || signer.address.startsWith("C")) return; // contracts hold tokens without trustlines
  if (`${token.code}:${token.issuer}` in (await balances(signer.address))) return;
  onStep?.(`Adding ${token.code} to the account`);
  await send(signer, trustOp(token.code, token.issuer), { classic: true });
}

/** Makes sure `signer` can hold and has some of `tokenSac`; tops up test USDC from the faucet. */
export async function ensureToken(signer: Signer, tokenSac: string, onStep?: (s: string) => void) {
  const token = TOKENS.find((t) => t.sac === tokenSac);
  if (!token?.issuer) return;
  const key = `${token.code}:${token.issuer}`;
  let bal = await balances(signer.address);
  if (!(key in bal)) {
    onStep?.(`Adding ${token.code} to the account`);
    await send(signer, trustOp(token.code, token.issuer), { classic: true });
  }
  bal = await balances(signer.address);
  if (Number(bal[key] ?? 0) < 500 && token.code === "USDC") {
    onStep?.("Getting test USDC from the faucet");
    const r = await fetch("/api/faucet", { method: "POST", body: JSON.stringify({ address: signer.address }) });
    const j = await r.json();
    if (!r.ok) throw new ChainError(j.error ?? "The faucet did not answer.");
  }
}

export async function findVault(owner: string): Promise<string | null> {
  const v = await readNative<string | null | undefined>(factoryOps.vaultOf(FACTORY, owner));
  return v ?? null;
}

/**
 * True when `vault` was made by Inlet's factory: the factory's vault for the
 * owner this contract reports is this very address. A look-alike contract
 * fails this, so the pay page never calls into it with the payer's signature.
 */
export async function isInletVault(vault: string): Promise<boolean> {
  try {
    const owner = await readNative<string>(vaultOps.owner(vault));
    return (await findVault(owner)) === vault;
  } catch {
    return false;
  }
}

export async function createVault(signer: Signer): Promise<string> {
  const res = await send(signer, factoryOps.createVault(FACTORY, signer.address));
  return Address.fromScVal(res.result!).toString();
}

export async function invoiceCount(vault: string): Promise<bigint> {
  return BigInt(await readNative<bigint>(vaultOps.invoiceCount(vault)));
}

export async function loadInvoice(vault: string, id: bigint): Promise<Invoice> {
  return decodeInvoice(id, scValToNative(await read(vaultOps.invoice(vault, id))));
}

/** Every invoice in the vault, read straight from the contract in pages of 50. */
export async function loadAllInvoices(vault: string, onProgress?: (n: number, total: number) => void): Promise<Invoice[]> {
  const count = await invoiceCount(vault);
  const starts: bigint[] = [];
  for (let s = 1n; s <= count; s += 50n) starts.push(s);
  const out: Invoice[] = [];
  for (let i = 0; i < starts.length; i += 4) {
    const pages = await Promise.all(starts.slice(i, i + 4).map(async (s) => decodeInvoicePage(await read(vaultOps.invoices(vault, s, 50)))));
    pages.forEach((p) => out.push(...p));
    onProgress?.(out.length, Number(count));
  }
  return out;
}

export async function createInvoice(signer: Signer, vault: string, a: { token: string; amount: bigint; due: bigint; refHash: string }) {
  const res = await send(signer, vaultOps.createInvoice(vault, a));
  return { id: BigInt(scValToNative(res.result!)), hash: res.hash };
}

export const recordExternal = (signer: Signer, vault: string, id: bigint, txHash: string) =>
  send(signer, vaultOps.recordExternal(vault, id, txHash));

export const cancelInvoice = (signer: Signer, vault: string, id: bigint) => send(signer, vaultOps.cancel(vault, id));

export const payThroughVault = (signer: Signer, vault: string, inv: Invoice) =>
  send(signer, vaultOps.pay(vault, inv.id, signer.address, inv.amount));

export const payToAddress = (signer: Signer, vault: string, inv: Invoice) =>
  send(signer, transferToInvoice({ token: inv.token, from: signer.address, vault, id: inv.id, amount: inv.amount }));

export async function booked(vault: string, token: string): Promise<bigint> {
  return BigInt(await readNative<bigint>(vaultOps.booked(vault, token)));
}

/** Moves booked money (settled invoices only) from the vault to the signer's own account. */
export async function withdrawBooked(signer: Signer, vault: string, token: string, amount: bigint) {
  await ensureTrustline(signer, token);
  return send(signer, vaultOps.withdraw(vault, token, signer.address, amount));
}
