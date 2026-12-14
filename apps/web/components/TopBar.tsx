import { Logo } from "./icons";

export function TopBar({ vault }: { vault?: string }) {
  return (
    <header className="topbar">
      <a className="brand" href="/">
        <Logo /> Inlet
      </a>
      <div style={{ display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap", justifyContent: "flex-end" }}>
        {vault && (
          <a className="vault-link mono" href={`https://stellar.expert/explorer/testnet/contract/${vault}`} target="_blank" rel="noreferrer" title="Your vault contract on the explorer">
            {vault.slice(0, 4)}…{vault.slice(-4)}
          </a>
        )}
        <span className="net">Testnet</span>
      </div>
    </header>
  );
}
