import deployments from "../../../deployments/testnet.json";

export const NETWORK = {
  name: "testnet",
  rpcUrl: deployments.rpcUrl,
  passphrase: deployments.networkPassphrase,
  horizonUrl: "https://horizon-testnet.stellar.org",
  friendbotUrl: "https://friendbot.stellar.org",
  explorer: "https://stellar.expert/explorer/testnet",
} as const;

export const FACTORY: string = deployments.factory;
export const VAULT_WASM_HASH: string = deployments.vaultWasmHash;

/**
 * Passkey smart accounts: the stellar-accounts v0.8.0 account build and the
 * testnet verifiers that go with it (smart-account-kit
 * docs/deployments-stellar-accounts-0.8-2026-10-25.md and demo/.env.example).
 */
export const SMART_ACCOUNT = {
  wasmHash: "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1",
  webauthnVerifier: "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F",
  ed25519Verifier: "CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4",
} as const;

export interface Token {
  code: string;
  /** Stellar Asset Contract address. */
  sac: string;
  /** Classic issuer, or null for the native asset. */
  issuer: string | null;
  label: string;
}

export const TOKENS: Token[] = [
  {
    code: "USDC",
    sac: deployments.testUsdc.sac,
    issuer: deployments.testUsdc.issuer,
    label: "USDC (test)",
  },
  { code: "XLM", sac: deployments.nativeSac, issuer: null, label: "XLM (testnet)" },
];

export const tokenBySac = (sac: string) => TOKENS.find((t) => t.sac === sac);
