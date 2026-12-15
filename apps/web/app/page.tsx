import { invoiceAddress } from "@inlet/core";
import { FACTORY, NETWORK } from "@/lib/config";
import { TopBar } from "@/components/TopBar";
import { Stamp } from "@/components/Stamp";

// A real vault from the testnet demo; its invoice No. 2 was paid by a plain transfer to this address.
const SAMPLE_VAULT = "CBS6CRUGJN4AW3HNTKO7CFG4QNVD3HVM6XA3AART4H77LW7EW2F5JV5K";

export default function Home() {
  const w = invoiceAddress(SAMPLE_VAULT, 2n);
  const groups = w.match(/.{1,4}/g)!;
  return (
    <>
      <TopBar />
      <main className="home">
        <section className="hero">
          <div className="hero-copy">
            <h1>Every invoice gets its own address.</h1>
            <p className="lede">
              Bill clients abroad in USDC on Stellar. Each invoice carries a pay-in address that belongs to it alone, so a payment from
              any wallet lands on the right invoice without a memo, and the invoice marks itself paid.
            </p>
            <div className="hero-actions">
              <a className="btn" href="/book">
                Open your invoice book
              </a>
              <a className="btn quiet" href="/try">
                Watch one get paid
              </a>
            </div>
            <p className="hint">Testnet preview. Sign up with a passkey: no wallet, no seed phrase, no fees.</p>
          </div>

          <figure className="hero-sheet" aria-label="Sample invoice">
            <div className="sheet">
              <Stamp date="15 DEC 2026" />
              <header className="sheet-head">
                <h2 className="sheet-no">
                  <small>Invoice</small>
                  No. 0002
                </h2>
                <div className="sheet-meta">
                  <p className="muted" style={{ fontSize: "var(--t-sm)" }}>
                    Total
                  </p>
                  <p style={{ fontWeight: 800, fontSize: "var(--t-xl)" }}>250.00 USDC</p>
                </div>
              </header>
              <dl className="parties">
                <div>
                  <dt>From</dt>
                  <dd>Rina Santoso, illustrator</dd>
                </div>
                <div>
                  <dt>Bill to</dt>
                  <dd>Northwind Studio</dd>
                </div>
              </dl>
              <p className="payin-label">Pay-in address</p>
              <p className="addr addr-anatomy">
                {groups.map((g, i) => (
                  <span key={i} className={i >= groups.length - 4 ? "id-part" : undefined}>
                    {g}
                  </span>
                ))}
              </p>
              <div className="anatomy">
                <p>
                  <span className="key vault-key" /> The freelancer's vault contract
                </p>
                <p>
                  <span className="key id-key" /> Invoice No. 2, folded into the address
                </p>
              </div>
            </div>
            <figcaption className="hint">
              Sample invoice. The address is real: it was paid on testnet by a plain token transfer.
            </figcaption>
          </figure>
        </section>

        <section id="how" className="how">
          <h2>How it works</h2>
          <ol className="steps">
            <li>
              <h3>Create an invoice</h3>
              <p>
                Sign up with a passkey; Inlet pays the network fees. Your invoice book is a contract of your own on Stellar. Each new
                invoice gets a number, and its pay-in address is the contract's address with that number folded in.
              </p>
            </li>
            <li>
              <h3>Send the link</h3>
              <p>
                The client opens a pay page, or pastes the address into any wallet or exchange that supports Stellar's W addresses. The
                invoice text rides in the link; only its fingerprint is stored on-chain, so an edited link is caught.
              </p>
            </li>
            <li>
              <h3>Watch it get stamped</h3>
              <p>
                The token's own transfer event names the invoice number. Inlet sees it within seconds, records it in your contract and
                stamps the invoice paid. A public receipt anyone can check follows.
              </p>
            </li>
          </ol>
        </section>

        <section className="why">
          <div>
            <h2>Why it exists</h2>
            <p>
              Card processors leave many freelancers out. Stripe in Indonesia, for example,{" "}
              <a
                href="https://support.stripe.com/questions/supported-payment-methods-currencies-and-businesses-for-stripe-accounts-in-indonesia"
                target="_blank"
                rel="noreferrer"
              >
                does not support cross-border transactions
              </a>
              . Stablecoins fix the rails, but matching payments by memo breaks the day a client forgets one. A separate address per
              invoice removes the memo altogether.
            </p>
          </div>
          <div>
            <h2>For builders</h2>
            <p>
              Contracts in Rust on Soroban SDK 30, using CAP-84 muxed contract addresses from Protocol 30. Factory on testnet:{" "}
              <a className="mono small" href={`${NETWORK.explorer}/contract/${FACTORY}`} target="_blank" rel="noreferrer">
                {FACTORY.slice(0, 8)}…{FACTORY.slice(-6)}
              </a>
              . Passkey wallets come from the Stellar Smart Account Kit, with a device key scoped to your vault for 30 days. Run the
              whole flow from a terminal with <code className="mono">npm run demo</code>.
            </p>
          </div>
        </section>
      </main>
      <footer className="foot hint">Inlet runs on Stellar testnet. Test USDC is issued by an Inlet test account, not by Circle.</footer>
    </>
  );
}
