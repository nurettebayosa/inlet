"use client";
import { Keypair, TransactionBuilder } from "@stellar/stellar-sdk";
import { NETWORK } from "./config";
import type { Signer } from "./chain";

/**
 * A testnet account kept in this browser's storage. It exists so anyone can
 * try Inlet without installing a wallet. Testnet only: the key never leaves
 * the device and holds nothing of value.
 */
export function deviceSigner(role: "freelancer" | "client"): Signer {
  const key = `inlet:testnet-key:${role}`;
  let secret = localStorage.getItem(key);
  if (!secret) {
    secret = Keypair.random().secret();
    localStorage.setItem(key, secret);
  }
  const kp = Keypair.fromSecret(secret);
  return {
    address: kp.publicKey(),
    kind: "device",
    async sign(envelope) {
      const tx = TransactionBuilder.fromXDR(envelope, NETWORK.passphrase);
      tx.sign(kp);
      return tx.toXDR();
    },
  };
}

export function forgetDeviceSigner(role: "freelancer" | "client") {
  localStorage.removeItem(`inlet:testnet-key:${role}`);
}

/** Freighter, if installed. Returns null when it is missing or the user declines. */
export async function freighterSigner(): Promise<Signer | null> {
  const f = await import("@stellar/freighter-api");
  const connected = await f.isConnected();
  if (!connected || ("isConnected" in connected && !connected.isConnected)) return null;
  const access = await f.requestAccess();
  if ("error" in access && access.error) return null;
  const address = access.address;
  if (!address) return null;
  return {
    address,
    kind: "freighter",
    async sign(envelope) {
      const res = await f.signTransaction(envelope, { networkPassphrase: NETWORK.passphrase, address });
      if ("error" in res && res.error) throw new Error(String(res.error.message ?? res.error));
      return res.signedTxXdr;
    },
  };
}
