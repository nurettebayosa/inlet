# AGENTS.md

Guide for coding agents and reviewers working in this repository.

## How to run

- `npm install` once (Node 22.18+; TypeScript runs through Node's type stripping, no build step).
- `npm run demo`: the whole flow on testnet in about a minute. Needs network access only.
- `npm run web`: the Next.js app on http://localhost:3100.
- `npm test`: TypeScript tests, web typecheck, `stellar contract build`, Rust tests.

## Layout

- `contracts/inlet_vault/src/lib.rs`: the vault. `test.rs` beside it.
- `contracts/inlet_factory/src/lib.rs`: the factory. Its tests import `target/wasm32v1-none/release/inlet_vault.wasm`, so build contracts first.
- `packages/core/src`: shared TypeScript (`address.ts` W encoding, `events.ts` parsers, `ops.ts` operation builders, `doc.ts` invoice text and hash). Imported by the demo and the web app as `@inlet/core`.
- `apps/web`: Next.js 16 App Router. Chain access in `lib/chain.ts` and `lib/flows.ts`; pages in `app/`.
- `apps/web/lib/passkey.ts`: passkey smart accounts (smart-account-kit). `passkeySigner` signs authorization entries, not envelopes: vault calls with the device key under the vault rule, everything else and `withdraw`/`refund` with the passkey. `send()` in `lib/chain.ts` routes such signers through `/api/relay`.
- `apps/web/app/api/relay/route.ts`: testnet fee sponsor. Allowlisted to Inlet's contracts (by address or WASM hash) and rate-limited per address.
- `apps/web/app/api/faucet/route.ts`: test-USDC faucet (needs the issuer secret).
- `deployments/testnet.json`: the contract IDs every client reads. Update it when you redeploy.

## Rules that keep it correct

- Never use a `MuxedAddress` as a storage key; invoices are keyed by `u64`.
- `booked <= balance` per token must hold after every call; the property test in `contracts/inlet_vault/src/test.rs` checks it.
- `record_external` stays owner-only (see README, "Design decisions").
- The invoice's `ref_hash` is `docHash(doc)` from `packages/core/src/doc.ts`: SHA-256 of canonical JSON. Change both sides together.
- The pay page and the receipt only serve vaults for which `factory.vault_of(vault.owner()) == vault`, and the pay page refuses tokens outside `TOKENS`. Keep both checks when adding pages that read or call a vault from a URL.
- The relayer must stay allowlisted: it pays fees with a server key for whatever it accepts. It must also keep refusing authorization entries its own key would cover (source-account credentials, or credentials naming the sponsor), checked before simulation and on the assembled transaction: `sponsorAuthRefusal` in `packages/core/src/relay.ts`, tested in `packages/core/test/relay.test.ts`.
- A receipt for a `PaidExternal` invoice checks the recorded transaction against the token's transfer event (token, amount, `to_muxed_id`) and says whether it verified; keep that check if the receipt changes.
- Testnet only. Do not add mainnet configuration or real keys. `apps/web/.env.local` is gitignored and holds only the testnet faucet issuer.
