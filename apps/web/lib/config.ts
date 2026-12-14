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
