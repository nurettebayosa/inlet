# AGENTS.md

Guide for coding agents and reviewers working in this repository.

## Run

- `npm install` once (Node 22.18+; TypeScript runs through Node's type stripping, no build step).
- `npm run demo`: the whole flow on testnet in about a minute. Needs network access only.
- `npm run web`: the Next.js app on http://localhost:3100.
- `npm test`: TypeScript tests, web typecheck, `stellar contract build`, Rust tests.

## Layout

- `contracts/inlet_vault/src/lib.rs`: the vault. `test.rs` beside it.
- `contracts/inlet_factory/src/lib.rs`: the factory. Its tests import `target/wasm32v1-none/release/inlet_vault.wasm`, so build contracts first.
- `packages/core/src`: shared TypeScript (`address.ts` W encoding, `events.ts` parsers, `ops.ts` operation builders, `doc.ts` invoice text and hash). Imported by the demo and the web app as `@inlet/core`.
- `apps/web`: Next.js 16 App Router. Chain access in `lib/chain.ts` and `lib/flows.ts`; pages in `app/`.
- `deployments/testnet.json`: the contract IDs every client reads. Update it when you redeploy.

## Rules that keep it correct

- Never use a `MuxedAddress` as a storage key; invoices are keyed by `u64`.
- `booked <= balance` per token must hold after every call; the property test in `contracts/inlet_vault/src/test.rs` checks it.
- `record_external` stays owner-only (see README, "Design decisions").
- The invoice's `ref_hash` is `docHash(doc)` from `packages/core/src/doc.ts`: SHA-256 of canonical JSON. Change both sides together.
- Testnet only. Do not add mainnet configuration or real keys. `apps/web/.env.local` is gitignored and holds only the testnet faucet issuer.
