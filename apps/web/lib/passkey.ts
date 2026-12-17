"use client";
import "./buffer-polyfill";
import { Address, Keypair, xdr } from "@stellar/stellar-sdk";
import {
  SmartAccountKit,
  LocalStorageAdapter,
  Ed25519Signer,
  signAuthEntryWithSigners,
  KNOWN_AUTH_DIGEST_SCHEMES,
  createEd25519Signer,
  createCallContractContext,
  LEDGERS_PER_DAY,
  SmartAccountError,
  SmartAccountErrorCode,
} from "smart-account-kit";
import { NETWORK, SMART_ACCOUNT } from "./config";
import type { Signer } from "./chain";

/**
 * Passkey sign-in for freelancers: an OpenZeppelin smart account (via the
 * Stellar Smart Account Kit) whose signer is a WebAuthn passkey. Testnet only;
 * the kit and the account contracts are unaudited.
 *
 * Asking for the passkey on every invoice would be tiring, and the book has to
 * record transfers by itself when they arrive. So at sign-up the passkey
 * approves one extra rule on the account: a key kept on this device may call
 * this freelancer's vault contract, and nothing else, for 30 days. Anything
 * outside the vault still needs the passkey.
 */
const SESSION_DAYS = 30;
const SESSION_KEY = "inlet:passkey-session";

export interface Session {
  wallet: string; // the smart account, C...
  vault?: string;
  secret?: string; // the device key allowed to call the vault
  ruleId?: number;
  validUntil?: number; // ledger
}

let kit: SmartAccountKit | null = null;
export function getKit(): SmartAccountKit {
  kit ??= new SmartAccountKit({
    rpcUrl: NETWORK.rpcUrl,
    networkPassphrase: NETWORK.passphrase,
    accountWasmHash: SMART_ACCOUNT.wasmHash,
    webauthnVerifierAddress: SMART_ACCOUNT.webauthnVerifier,
    ed25519VerifierAddress: SMART_ACCOUNT.ed25519Verifier,
    relayerUrl: `${location.origin}/api/relay`,
    // Mercury, passed through Inlet's server, which fills in a wallet birth Mercury did not record (see /api/indexer).
    indexerUrl: `${location.origin}/api/indexer`,
    storage: new LocalStorageAdapter("inlet:passkey"),
  });
  return kit;
}

export const loadSession = (): Session | null => {
  const raw = localStorage.getItem(SESSION_KEY);
  return raw ? (JSON.parse(raw) as Session) : null;
};
const saveSession = (s: Session) => localStorage.setItem(SESSION_KEY, JSON.stringify(s));
export const forgetSession = () => localStorage.removeItem(SESSION_KEY);

/** Creates a passkey and deploys a smart account for it; the relayer pays. */
export async function createPasskeyWallet(name: string): Promise<Session> {
  const res = await getKit().createWallet("Inlet", name || "Inlet freelancer", { autoSubmit: true });
  if (res.submitResult && !res.submitResult.success) throw new Error(res.submitResult.error.message);
  const s: Session = { wallet: res.contractId };
  saveSession(s);
  return s;
}

/** Reconnects to the wallet saved on this device, asking for the passkey only if needed. */
export async function connectPasskeyWallet(prompt = false): Promise<Session | null> {
  const r = await getKit().connectWallet(prompt ? { prompt: true } : undefined);
  if (!r) return null;
  const saved = loadSession();
  const s: Session = saved?.wallet === r.contractId ? saved : { wallet: r.contractId };
  saveSession(s);
  return s;
}

/**
 * On a browser with no record of the wallet, the kit asks the public indexer how the wallet was born
 * and refuses it if that record is missing. Seen on testnet 17 Dec 2026 (Mercury: "missing_birth").
 */
export const isUnverifiedWallet = (e: unknown) =>
  e instanceof SmartAccountError && e.code === SmartAccountErrorCode.WALLET_PROVENANCE_UNVERIFIED;

/**
 * Passkey approves a rule letting a new device key call `vault` for 30 days.
 * Returns the session with the key and the rule id.
 */
export async function grantVaultSession(s: Session, vault: string, latestLedger: number): Promise<Session> {
  const k = getKit();
  const device = Keypair.random();
  const signer = createEd25519Signer(SMART_ACCOUNT.ed25519Verifier, Buffer.from(device.rawPublicKey()));
  const validUntil = latestLedger + SESSION_DAYS * LEDGERS_PER_DAY;
  const tx = await k.rules.add(createCallContractContext(vault), "Inlet book", [signer], new Map(), validUntil);
  const res = await k.signAndSubmitAdmin(tx);
  if (!res.success) throw new Error(res.error.message);
  const rule = tx.result as unknown as { id: number };
  const next: Session = { ...s, vault, secret: device.secret(), ruleId: Number(rule.id), validUntil };
  saveSession(next);
  return next;
}

export const sessionUsable = (s: Session | null, latestLedger: number) =>
  !!s?.secret && s.ruleId !== undefined && !!s.vault && (s.validUntil ?? 0) > latestLedger + 100;

const credentialAddress = (e: xdr.SorobanAuthorizationEntry): string | null => {
  const c = e.credentials as unknown as { addressV2?: { address: xdr.ScAddress }; address?: { address: xdr.ScAddress } };
  const a = c.addressV2 ?? c.address;
  return a ? Address.fromScAddress(a.address).toString() : null;
};
const rootCall = (e: xdr.SorobanAuthorizationEntry): { contract: string; fn: string } | null => {
  const inv = e.rootInvocation as unknown as {
    function: { contractFn?: { contractAddress: xdr.ScAddress; functionName: { toString(): string } } };
  };
  const cf = inv.function.contractFn;
  if (!cf) return null;
  // SDK 17 gives an XdrString here; its toString() is the function name.
  return { contract: Address.fromScAddress(cf.contractAddress).toString(), fn: String(cf.functionName) };
};

/** Vault calls that move money out. The app asks for the passkey for these even while the device rule is valid. */
const MOVES_MONEY = new Set(["withdraw", "refund"]);

/**
 * A Signer for the passkey wallet. Calls on the vault are signed by the device
 * key under the vault rule; anything else, and any call that moves money out
 * of the vault, asks for the passkey (default rule).
 *
 * The account enforces the vault rule (this contract only, until it expires).
 * Asking for the passkey on withdraw and refund is this app's choice: the rule
 * itself cannot tell one vault function from another.
 */
export function passkeySigner(session: Session): Signer {
  return {
    address: session.wallet,
    kind: "passkey",
    async sign() {
      throw new Error("A smart account does not sign transaction envelopes; its calls go through the relayer.");
    },
    async authorize(entry, latestLedger) {
      if (credentialAddress(entry) !== session.wallet) return entry;
      const expiration = latestLedger + 100;
      const s = loadSession() ?? session;
      const call = rootCall(entry);
      if (sessionUsable(s, latestLedger) && !!call && call.contract === s.vault && !MOVES_MONEY.has(call.fn)) {
        const device = Ed25519Signer.fromSecret(s.secret!, SMART_ACCOUNT.ed25519Verifier);
        return signAuthEntryWithSigners(entry, [device], {
          networkPassphrase: NETWORK.passphrase,
          authDigestScheme: KNOWN_AUTH_DIGEST_SCHEMES[SMART_ACCOUNT.wasmHash],
          contextRuleIds: [s.ruleId!],
          expiration,
        });
      }
      return getKit().signAuthEntry(entry, { contextRuleIds: [0], expiration });
    },
  };
}
