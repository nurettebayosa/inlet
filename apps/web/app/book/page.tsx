"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { docHash, encodeDoc, fromStroops, toStroops, type Invoice, type InvoiceDoc } from "@inlet/core";
import { TOKENS, NETWORK, tokenBySac } from "@/lib/config";
import { deviceSigner } from "@/lib/signers";
import {
  loadSession,
  passkeySigner,
  createPasskeyWallet,
  connectPasskeyWallet,
  grantVaultSession,
  sessionUsable,
  isUnverifiedWallet,
  type Session,
} from "@/lib/passkey";
import { latestLedger, oldestLedger, watch, ChainError, type Signer, type WatchHandlers } from "@/lib/chain";
import {
  ensureAccount,
  findVault,
  createVault,
  loadAllInvoices,
  loadInvoice,
  createInvoice,
  recordExternal,
  cancelInvoice,
  booked,
  withdrawBooked,
} from "@/lib/flows";
import { loadDocs, saveDoc } from "@/lib/store";
import { Sheet, invoiceNo, money } from "@/components/Sheet";
import { StatusMark, type ViewStatus } from "@/components/Status";
import { CopyButton } from "@/components/Address";
import { useToast } from "@/components/Toasts";
import { TopBar } from "@/components/TopBar";
import { Plus, Search, Download, External, Alert } from "@/components/icons";

const PAGE_SIZE = 20;
type Filter = "all" | "open" | "paid" | "closed";

/** How far back the live watcher starts (about 2.8 hours); older payments are found by a slower catch-up. */
const LIVE_LEDGERS = 2000;

export default function Book() {
  const toast = useToast();
  const [signer, setSigner] = useState<Signer | null>(null);
  const [phase, setPhase] = useState<"loading" | "setup" | "ready" | "error">("loading");
  const [step, setStep] = useState("");
  const [error, setError] = useState("");
  const [vault, setVault] = useState<string | null>(null);
  const [invoices, setInvoices] = useState<Map<string, Invoice>>(new Map());
  const [docs, setDocs] = useState<Record<string, InvoiceDoc>>({});
  const [received, setReceived] = useState<Set<string>>(new Set());
  const [landing, setLanding] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [composing, setComposing] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [loaded, setLoaded] = useState<[number, number] | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const [session, setSession] = useState<Session | null>(null);
  const [needsGrant, setNeedsGrant] = useState(false);

  // Who am I, and do I have a vault yet? A passkey wallet saved on this device wins over the test account.
  useEffect(() => {
    const saved = loadSession();
    const s = saved ? passkeySigner(saved) : deviceSigner("freelancer");
    setSession(saved);
    setSigner(s);
    findVault(s.address)
      .then((v) => {
        if (v) {
          setVault(v);
          setPhase("ready");
          if (saved) latestLedger().then((l) => setNeedsGrant(!sessionUsable(saved, l)));
        } else setPhase("setup");
      })
      .catch((e) => {
        setError(e instanceof Error ? e.message : String(e));
        setPhase("error");
      });
  }, []);

  const refreshAll = useCallback(async (v: string) => {
    const all = await loadAllInvoices(v, (n, t) => setLoaded([n, t]));
    setInvoices(new Map(all.map((i) => [i.id.toString(), i])));
    setDocs(loadDocs(v));
    setLoaded(null);
    return all;
  }, []);

  const refreshOne = useCallback(async (v: string, id: bigint) => {
    const inv = await loadInvoice(v, id);
    setInvoices((m) => new Map(m).set(id.toString(), inv));
    return inv;
  }, []);

  useEffect(() => {
    if (phase !== "ready" || !vault) return;
    refreshAll(vault).then((all) => {
      const focus = new URLSearchParams(location.search).get("focus");
      if (focus && all.some((i) => i.id.toString() === focus)) setSelected(focus);
      else if (all.length) setSelected((s) => s ?? all[all.length - 1].id.toString());
      else setComposing(true);
    });
  }, [phase, vault, refreshAll]);

  // Serialize writes from this device so sequence numbers never collide.
  const enqueue = useCallback(<T,>(job: () => Promise<T>) => {
    const next = queue.current.then(job, job);
    queue.current = next.catch(() => {});
    return next;
  }, []);

  // Watch the chain: a transfer naming an open invoice is recorded on the spot.
  const invoicesRef = useRef(invoices);
  invoicesRef.current = invoices;
  const handled = useRef(new Set<string>());
  useEffect(() => {
    if (phase !== "ready" || !vault || !signer) return;
    let stop = () => {};
    let stopBack = () => {};
    let tick: ReturnType<typeof setInterval> | undefined;
    let cancelled = false;
    latestLedger().then(async (now) => {
      if (cancelled) return;
      const tokens = TOKENS.map((t) => t.sac);
      const on: WatchHandlers = {
          transfer: (t) => {
            if (t.toMuxedId == null) return;
            const key = t.toMuxedId.toString();
            const inv = invoicesRef.current.get(key);
            if (!inv || inv.status !== "Open" || inv.token !== t.token) return;
            if (t.amount < inv.amount) {
              toast(`Received ${fromStroops(t.amount, 2)} for No. ${invoiceNo(inv.id)}, less than the ${money(inv.amount, inv.token)} due.`);
              return;
            }
            // The live watcher and the catch-up below can both see one transfer.
            if (handled.current.has(`${t.txHash}:${key}`)) return;
            handled.current.add(`${t.txHash}:${key}`);
            // The token's own event already proves the money arrived: stamp now,
            // then book it in the contract in the background.
            setReceived((s) => new Set(s).add(key));
            setInvoices((m) => new Map(m).set(key, { ...inv, status: "PaidExternal", externalTx: t.txHash, settledLedger: t.ledger }));
            setSelected(key);
            setComposing(false);
            setLanding(key);
            enqueue(async () => {
              await recordExternal(signer, vault, inv.id, t.txHash);
              await refreshOne(vault, inv.id);
            })
              .then(() => {
                toast(
                  <>
                    Invoice No. {invoiceNo(inv.id)} paid.{" "}
                    <a href={`${NETWORK.explorer}/tx/${t.txHash}`} target="_blank" rel="noreferrer">
                      See the payment
                    </a>
                  </>,
                );
              })
              .catch((e) => {
                toast(`Payment seen, but recording it failed: ${e instanceof Error ? e.message : e}`);
                refreshOne(vault, inv.id);
              })
              .finally(() =>
                setReceived((s) => {
                  const n = new Set(s);
                  n.delete(key);
                  return n;
                }),
              );
          },
          vault: (e) => {
            if (e.kind !== "invoice_paid" || e.payer == null) return;
            const key = e.id.toString();
            const before = invoicesRef.current.get(key);
            refreshOne(vault, e.id).then(() => {
              if (before?.status === "Open") {
                setSelected(key);
                setComposing(false);
                setLanding(key);
                toast(`Invoice No. ${invoiceNo(e.id)} paid through Inlet.`);
              }
            });
          },
      };
      stop = watch({ vault, tokens, fromLedger: Math.max(1, now - LIVE_LEDGERS) }, on);
      // While the book is open, remember how far it has watched, on this device.
      const seenKey = `inlet:watched:${vault}`;
      const lastSeen = Number(localStorage.getItem(seenKey)) || 0;
      localStorage.setItem(seenKey, String(now));
      tick = setInterval(() => latestLedger().then((l) => localStorage.setItem(seenKey, String(l)), () => {}), 30_000);
      // Then look back over the gap since this book last watched (or the RPC's whole
      // event window on a new device), slowly, so a payment made while the book was
      // closed is still found without delaying live ones.
      const oldest = await oldestLedger().catch(() => null);
      if (cancelled || oldest == null) return;
      const from = Math.max(oldest + 10, lastSeen - 20);
      if (from >= now - LIVE_LEDGERS) return;
      stopBack = watch({ vault, tokens, fromLedger: from, toLedger: now - LIVE_LEDGERS, everyMs: 3000 }, { transfer: on.transfer });
    });
    return () => {
      cancelled = true;
      clearInterval(tick);
      stop();
      stopBack();
    };
  }, [phase, vault, signer, enqueue, refreshOne, toast]);

  async function setup() {
    if (!signer) return;
    setPhase("loading");
    try {
      await ensureAccount(signer, setStep);
      setStep("Creating your invoice book on Stellar");
      const v = await createVault(signer);
      setVault(v);
      setPhase("ready");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setPhase("error");
    }
  }

  /** Passkey sign-up: create the passkey and wallet, the vault, then the 30-day device rule. */
  async function setupWithPasskey(existing: boolean) {
    setPhase("loading");
    try {
      setStep(existing ? "Choose your passkey" : "Create a passkey for Inlet (1 of 3)");
      const s = existing ? await connectPasskeyWallet(true) : await createPasskeyWallet("Inlet freelancer");
      if (!s) throw new Error("No passkey wallet was chosen.");
      const pk = passkeySigner(s);
      setSigner(pk);
      setSession(s);
      setStep("Looking for your invoice book");
      let v = await findVault(s.wallet);
      if (!v) {
        setStep("Approve your invoice book with your passkey (2 of 3)");
        v = await createVault(pk);
      }
      setVault(v);
      if (!sessionUsable(s, await latestLedger())) {
        setStep("Let this device keep your book for 30 days (3 of 3)");
        setSession(await grantVaultSession(s, v, await latestLedger()));
      }
      setPhase("ready");
    } catch (e) {
      setError(
        existing && isUnverifiedWallet(e)
          ? "This browser cannot open that passkey's book yet. The public wallet indexer has not recorded how the wallet was created, and Inlet will not open a wallet it cannot verify. Open Inlet in the browser where you signed up, or sign up again here (it is testnet)."
          : e instanceof Error
            ? e.message
            : String(e),
      );
      setPhase("error");
    }
  }

  async function renewGrant() {
    if (!session || !vault) return;
    try {
      setSession(await grantVaultSession(session, vault, await latestLedger()));
      setNeedsGrant(false);
      toast("This device can keep your book for the next 30 days.");
    } catch (e) {
      toast(`Not renewed: ${e instanceof Error ? e.message : e}`);
    }
  }

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return [...invoices.values()]
      .sort((a, b) => (a.id < b.id ? 1 : -1))
      .filter((i) => {
        if (filter === "open") return i.status === "Open";
        if (filter === "paid") return i.status === "Paid" || i.status === "PaidExternal";
        if (filter === "closed") return i.status === "Cancelled" || i.status === "Refunded";
        return true;
      })
      .filter((i) => {
        if (!q) return true;
        const d = docs[i.id.toString()];
        const hay = [invoiceNo(i.id), d?.to, d?.from, d?.note, ...(d?.items.map((x) => x.what) ?? [])].join(" ").toLowerCase();
        return hay.includes(q);
      });
  }, [invoices, docs, filter, query]);

  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const pageRows = rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  useEffect(() => setPage(0), [filter, query]);

  const current = selected ? invoices.get(selected) : undefined;
  const currentDoc = selected ? docs[selected] ?? null : null;
  const viewStatus = (i: Invoice): ViewStatus => (received.has(i.id.toString()) ? "Received" : i.status);

  function payLink(i: Invoice) {
    const d = docs[i.id.toString()];
    return `${location.origin}/pay/${vault}/${i.id}${d ? `?d=${encodeDoc(d)}` : ""}`;
  }
  function receiptLink(i: Invoice) {
    const d = docs[i.id.toString()];
    return `${location.origin}/r/${vault}/${i.id}${d ? `?d=${encodeDoc(d)}` : ""}`;
  }

  function exportCsv() {
    const head = ["invoice", "bill_to", "amount", "token", "status", "payer", "payment_tx", "settled_ledger"];
    const lines = [...invoices.values()]
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .map((i) => {
        const d = docs[i.id.toString()];
        return [invoiceNo(i.id), d?.to ?? "", fromStroops(i.amount, 2), tokenBySac(i.token)?.code ?? i.token, i.status, i.payer ?? "", i.externalTx ?? "", i.settledLedger || ""]
          .map((v) => `"${String(v).replace(/"/g, '""')}"`)
          .join(",");
      });
    const blob = new Blob([[head.join(","), ...lines].join("\n")], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `inlet-invoices-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
  }

  if (phase === "loading" || phase === "setup" || phase === "error") {
    return (
      <>
        <TopBar />
        <main className="setup">
          <div className="panel setup-card">
            <h1>Your invoice book</h1>
            {phase === "loading" && (
              <p className="muted" role="status" style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <span className="spinner" /> {step || "Opening your invoice book"}
              </p>
            )}
            {phase === "setup" && (
              <>
                <p>
                  Inlet keeps your invoices in a contract of your own on Stellar. Every invoice in it gets its own pay-in address, so
                  clients can pay from any wallet without a memo.
                </p>
                <p className="hint">
                  Testnet preview. Sign up with a passkey (your fingerprint, face or device PIN): no seed phrase, and Inlet pays the
                  network fees. Or use a test account kept in this browser. Nothing here is real money.
                </p>
                <div className="setup-actions">
                  <button className="btn" onClick={() => setupWithPasskey(false)}>
                    Sign up with a passkey
                  </button>
                  <button className="btn quiet" onClick={setup}>
                    Use a test account instead
                  </button>
                </div>
                <button className="link-btn" onClick={() => setupWithPasskey(true)}>
                  I already have an Inlet passkey
                </button>
              </>
            )}
            {phase === "error" && (
              <>
                <div className="banner bad" role="alert">
                  <Alert />
                  <p>{error}</p>
                </div>
                <button className="btn quiet" onClick={() => location.reload()}>
                  Try again
                </button>
              </>
            )}
          </div>
        </main>
      </>
    );
  }

  return (
    <>
      <TopBar vault={vault ?? undefined} />
      <main className="book">
        <section className="ledger" aria-label="Invoices">
          {needsGrant && (
            <div className="banner warn grant">
              <Alert />
              <div>
                <p>This device can no longer write to your book on its own. New payments will not be recorded until you allow it again.</p>
                <button className="btn quiet small" onClick={renewGrant}>
                  Allow for 30 days with your passkey
                </button>
              </div>
            </div>
          )}
          <div className="ledger-tools">
            <button
              className="btn"
              onClick={() => {
                setComposing(true);
                setSelected(null);
              }}
            >
              <Plus /> New invoice
            </button>
            <button className="btn quiet" onClick={exportCsv} disabled={invoices.size === 0}>
              <Download /> CSV
            </button>
          </div>
          <label className="search">
            <Search />
            <span className="visually-hidden">Search invoices</span>
            <input
              className="input"
              type="search"
              placeholder="Search by client, work or number"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <div className="filters" role="radiogroup" aria-label="Show">
            {(["all", "open", "paid", "closed"] as Filter[]).map((f) => (
              <button key={f} role="radio" aria-checked={filter === f} className="chip" onClick={() => setFilter(f)}>
                {f === "all" ? "All" : f === "open" ? "Open" : f === "paid" ? "Paid" : "Closed"}
              </button>
            ))}
          </div>

          {loaded && (
            <p className="hint" role="status">
              Reading invoices from the contract: {loaded[0]} of {loaded[1]}
            </p>
          )}

          <ol className="rows">
            {pageRows.map((i) => {
              const key = i.id.toString();
              const d = docs[key];
              return (
                <li key={key}>
                  <button
                    className="row"
                    aria-current={selected === key && !composing ? "true" : undefined}
                    onClick={() => {
                      setSelected(key);
                      setComposing(false);
                    }}
                  >
                    <span className="row-no">{invoiceNo(i.id)}</span>
                    <span className="row-who">{d?.to ?? <span className="muted">No text on this device</span>}</span>
                    <span className="row-amt">{money(i.amount, i.token)}</span>
                    <StatusMark status={viewStatus(i)} />
                  </button>
                </li>
              );
            })}
          </ol>
          {rows.length === 0 && !loaded && (
            <p className="empty">
              {invoices.size === 0 ? "No invoices yet. Create one and send its link to your client." : "Nothing matches. Clear the search or pick All."}
            </p>
          )}
          {signer && vault && <VaultBalance signer={signer} vault={vault} invoices={invoices} enqueue={enqueue} />}
          {rows.length > PAGE_SIZE && (
            <nav className="pager" aria-label="Pages">
              <button className="btn quiet small" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
                Previous
              </button>
              <span className="muted">
                Page {page + 1} of {pages}, {rows.length} invoices
              </span>
              <button className="btn quiet small" disabled={page >= pages - 1} onClick={() => setPage((p) => p + 1)}>
                Next
              </button>
            </nav>
          )}
        </section>

        <section className="desk" aria-label={composing ? "New invoice" : "Invoice"}>
          {composing && signer && vault ? (
            <Composer
              onCancel={invoices.size ? () => setComposing(false) : undefined}
              onCreate={async (doc, token, amount, due) => {
                const refHash = await docHash(doc);
                const { id } = await enqueue(() => createInvoice(signer, vault, { token, amount, due, refHash }));
                saveDoc(vault, id, doc);
                setDocs(loadDocs(vault));
                await refreshOne(vault, id);
                setSelected(id.toString());
                setComposing(false);
                toast(`Invoice No. ${invoiceNo(id)} created. Send its pay link to your client.`);
              }}
            />
          ) : current ? (
            <>
              <Sheet
                key={`${current.id}-${landing === selected}`}
                vault={vault!}
                invoice={current}
                doc={currentDoc}
                landing={landing === selected}
              />
              <div className="sheet-actions">
                {current.status === "Open" ? (
                  <>
                    <CopyButton text={payLink(current)} label="Copy pay link" className="btn" />
                    <a className="btn quiet" href={payLink(current)} target="_blank" rel="noreferrer">
                      <External /> Open pay page
                    </a>
                    <button
                      className="btn quiet"
                      onClick={() =>
                        enqueue(() => cancelInvoice(signer!, vault!, current.id))
                          .then(() => refreshOne(vault!, current.id))
                          .then(() => toast(`Invoice No. ${invoiceNo(current.id)} cancelled.`))
                          .catch((e) => toast(e instanceof Error ? e.message : String(e)))
                      }
                    >
                      Cancel invoice
                    </button>
                  </>
                ) : received.has(selected!) ? null : current.status === "Paid" || current.status === "PaidExternal" ? (
                  <>
                    <a className="btn" href={receiptLink(current)} target="_blank" rel="noreferrer">
                      <External /> Open receipt
                    </a>
                    <CopyButton text={receiptLink(current)} label="Copy receipt link" />
                    {current.externalTx && (
                      <a className="btn quiet" href={`${NETWORK.explorer}/tx/${current.externalTx}`} target="_blank" rel="noreferrer">
                        Payment on the explorer
                      </a>
                    )}
                  </>
                ) : null}
              </div>
              {received.has(selected!) && (
                <p className="hint" role="status" style={{ marginTop: "var(--s3)", display: "flex", gap: 8, alignItems: "center" }}>
                  <span className="spinner" /> Payment seen on-chain. Recording it in your contract.
                </p>
              )}
              {!currentDoc && (
                <p className="hint" style={{ marginTop: "var(--s3)" }}>
                  The invoice text is kept on the device that created it. Amount, status and payment come from the contract.
                </p>
              )}
            </>
          ) : (
            <p className="empty">Pick an invoice, or create a new one.</p>
          )}
        </section>
      </main>
    </>
  );
}

function Composer({
  onCreate,
  onCancel,
}: {
  onCreate: (doc: InvoiceDoc, token: string, amount: bigint, due: bigint) => Promise<void>;
  onCancel?: () => void;
}) {
  const [from, setFrom] = useState(() => (typeof localStorage !== "undefined" && localStorage.getItem("inlet:from")) || "");
  const [to, setTo] = useState("");
  const [items, setItems] = useState([{ what: "", amount: "" }]);
  const [token, setToken] = useState(TOKENS[0].sac);
  const [due, setDue] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [tried, setTried] = useState(false);

  const parsed = items.map((it) => {
    try {
      return it.amount.trim() ? toStroops(it.amount) : null;
    } catch {
      return null;
    }
  });
  const total = parsed.reduce<bigint>((s, v) => s + (v ?? 0n), 0n);
  const itemsOk = items.every((it, i) => it.what.trim() && parsed[i] != null && parsed[i]! > 0n);
  const ok = from.trim() && to.trim() && itemsOk && total > 0n;
  const code = TOKENS.find((t) => t.sac === token)?.code ?? "";

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setTried(true);
    if (!ok) return;
    setBusy(true);
    setErr("");
    localStorage.setItem("inlet:from", from.trim());
    const doc: InvoiceDoc = {
      v: 1,
      from: from.trim(),
      to: to.trim(),
      items: items.map((it, i) => ({ what: it.what.trim(), amount: fromStroops(parsed[i]!, 2) })),
      ...(note.trim() ? { note: note.trim() } : {}),
    };
    const dueTs = due ? BigInt(Math.floor(new Date(`${due}T23:59:59Z`).getTime() / 1000)) : 0n;
    try {
      await onCreate(doc, token, total, dueTs);
    } catch (e) {
      setErr(e instanceof ChainError || e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  return (
    <form className="sheet composer" onSubmit={submit} noValidate>
      <header className="sheet-head">
        <h2 className="sheet-no">
          <small>New invoice</small>
          No. ····
        </h2>
      </header>
      <div className="parties">
        <label className="field">
          <span>From</span>
          <input className="input" value={from} onChange={(e) => setFrom(e.target.value)} placeholder="Your name or studio" aria-invalid={tried && !from.trim()} />
        </label>
        <label className="field">
          <span>Bill to</span>
          <input className="input" value={to} onChange={(e) => setTo(e.target.value)} placeholder="Client name" aria-invalid={tried && !to.trim()} />
        </label>
      </div>
      <fieldset className="items">
        <legend>Work</legend>
        {items.map((it, i) => (
          <div className="item" key={i}>
            <input
              className="input"
              aria-label={`Work, line ${i + 1}`}
              placeholder="What you did"
              value={it.what}
              aria-invalid={tried && !it.what.trim()}
              onChange={(e) => setItems((xs) => xs.map((x, j) => (j === i ? { ...x, what: e.target.value } : x)))}
            />
            <input
              className="input amt-in"
              aria-label={`Amount, line ${i + 1}`}
              inputMode="decimal"
              placeholder="0.00"
              value={it.amount}
              aria-invalid={tried && (parsed[i] == null || parsed[i]! <= 0n)}
              onChange={(e) => setItems((xs) => xs.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))}
            />
            {items.length > 1 && (
              <button type="button" className="btn quiet small" onClick={() => setItems((xs) => xs.filter((_, j) => j !== i))} aria-label={`Remove line ${i + 1}`}>
                Remove
              </button>
            )}
          </div>
        ))}
        <button type="button" className="btn quiet small" onClick={() => setItems((xs) => [...xs, { what: "", amount: "" }])}>
          <Plus /> Add a line
        </button>
      </fieldset>
      <div className="parties">
        <label className="field">
          <span>Paid in</span>
          <select className="select" value={token} onChange={(e) => setToken(e.target.value)}>
            {TOKENS.map((t) => (
              <option key={t.sac} value={t.sac}>
                {t.label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Due date (optional)</span>
          <input className="input" type="date" value={due} onChange={(e) => setDue(e.target.value)} />
        </label>
      </div>
      <label className="field">
        <span>Note for the client (optional)</span>
        <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Thanks for the work together" />
      </label>
      <div className="total">
        <span>Total</span>
        <span className="amount">
          {fromStroops(total, 2)} {code}
        </span>
      </div>
      {tried && !ok && <p className="error-text">Fill in who it is from, who pays, and each line with an amount above zero.</p>}
      {err && (
        <div className="banner bad" role="alert">
          <Alert />
          <p>{err}</p>
        </div>
      )}
      <div className="sheet-actions">
        <button className="btn" type="submit" disabled={busy}>
          {busy ? (
            <>
              <span className="spinner" /> Creating on Stellar
            </>
          ) : (
            "Create invoice"
          )}
        </button>
        {onCancel && (
          <button type="button" className="btn quiet" onClick={onCancel} disabled={busy}>
            Discard
          </button>
        )}
      </div>
      <p className="hint">The text stays on this device and in the pay link. Only its fingerprint goes on-chain.</p>
    </form>
  );
}

/**
 * What the vault holds per token, all of it matched to settled invoices, and a
 * way to move it to the freelancer's own account. Unmatched deposits are never
 * counted here: the contract only lets booked money leave.
 */
function VaultBalance({
  signer,
  vault,
  invoices,
  enqueue,
}: {
  signer: Signer;
  vault: string;
  invoices: Map<string, Invoice>;
  enqueue: <T>(job: () => Promise<T>) => Promise<T>;
}) {
  const toast = useToast();
  const [held, setHeld] = useState<{ sac: string; code: string; amount: bigint }[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  // Re-read whenever an invoice settles. The optimistic stamp marks an invoice paid before
  // record_external lands, so the settled ledger is part of the trigger, not just the status.
  const settled = useMemo(
    () =>
      [...invoices.values()]
        .filter((i) => i.status !== "Open" && i.status !== "Cancelled")
        .map((i) => `${i.id}:${i.status}:${i.settledLedger}`)
        .join(","),
    [invoices],
  );
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let live = true;
    Promise.all(TOKENS.map(async (t) => ({ sac: t.sac, code: t.code, amount: await booked(vault, t.sac).catch(() => 0n) }))).then((r) => {
      if (live) setHeld(r.filter((x) => x.amount > 0n));
    });
    return () => {
      live = false;
    };
  }, [vault, settled, tick]);

  if (held.length === 0) return null;
  return (
    <div className="vault-balance">
      <p className="vault-balance-head">In your vault</p>
      <ul>
        {held.map((h) => (
          <li key={h.sac}>
            <span className="row-amt">
              {fromStroops(h.amount, 2)} {h.code}
            </span>
            <button
              className="btn quiet small"
              disabled={busy !== null}
              onClick={async () => {
                setBusy(h.sac);
                try {
                  const res = await enqueue(() => withdrawBooked(signer, vault, h.sac, h.amount));
                  toast(
                    <>
                      Moved {fromStroops(h.amount, 2)} {h.code} to your account.{" "}
                      <a href={`${NETWORK.explorer}/tx/${res.hash}`} target="_blank" rel="noreferrer">
                        See the transfer
                      </a>
                    </>,
                  );
                  setTick((n) => n + 1);
                } catch (e) {
                  toast(`Withdrawal failed: ${e instanceof Error ? e.message : e}`);
                } finally {
                  setBusy(null);
                }
              }}
            >
              {busy === h.sac ? <span className="spinner" /> : null} Withdraw
            </button>
          </li>
        ))}
      </ul>
      <p className="hint">Only money matched to paid invoices can leave the vault.</p>
    </div>
  );
}
