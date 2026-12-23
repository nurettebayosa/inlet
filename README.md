# Inlet

**Every invoice gets its own Stellar address.** A freelancer bills a client abroad in USDC. The invoice carries a pay-in address that belongs to it alone, so a payment from any wallet lands on the right invoice without a memo, and the invoice marks itself paid.

![The /try page: the client pays on the left, and the freelancer's copy stamps itself PAID on the right](docs/split-screen-paid.png)

**Demo video (1:56):** https://youtu.be/_stCCsjiXvI · **Live (testnet):** https://inlet-mauve.vercel.app

Built for Stellar Hacks: Full Orbit. **Testnet only.** The test USDC used here is issued by an Inlet testnet account, not by Circle.

## For judges: where each criterion lives

| Criterion | Check it here |
|---|---|
| Working product | [One command, in a terminal](#one-command-in-a-terminal): `npm run demo` runs the whole flow on testnet in about a minute; [On-chain (testnet)](#on-chain-testnet) lists the contract IDs and both payment transactions |
| Innovation | [How it works](#how-it-works): one pay-in `W` address per invoice (CAP-84, Protocol 30), so no memo and no contract per invoice |
| Market fit | [Who it is for](#who-it-is-for): freelancers billing abroad from countries card processors leave out |
| Code quality | [Tests](#tests) (27 Rust, 29 TypeScript, each suite checked by breaking the code on purpose), [Verified build (SEP-55)](#verified-build-sep-55), [Design decisions and limits](#design-decisions-and-limits) |

## Who it is for

Freelancers in countries that card processors leave out. Stripe accounts in Indonesia, for example, [do not support cross-border transactions](https://support.stripe.com/questions/supported-payment-methods-currencies-and-businesses-for-stripe-accounts-in-indonesia), so an Indonesian illustrator cannot bill a studio in Germany through Stripe. Stablecoins fix the rails. What breaks next is matching: invoicing tools on Stellar match payments by memo, and the day a client forgets the memo the money lands with no invoice attached.

## How it works

Each freelancer has a **vault**, a contract of their own made by the Inlet factory. Each invoice in it has a number, and its pay-in address is the vault's contract address with that number folded in: a CAP-84 muxed contract address (`W…`), new in Protocol 30.

```
WBS6CRUGJN4AW3HNTKO7CFG4QNVD3HVM6XA3AART4H77LW7EW2F5I AAAAAAAAAAAAJJPU
└─────── the vault, CBS6C…JV5K, as 32 bytes ────────┘ └ invoice No. 2 (u64) + checksum
```

A client can pay in two ways:

1. **From a wallet or exchange**: a plain token `transfer` to the `W` address. The vault is not called. The token's own `transfer` event carries `to_muxed_id = 2`, and Inlet's book (or anyone watching the chain) matches it to invoice No. 2 within seconds. The freelancer's book then calls `record_external`, which only succeeds if the vault really holds that much money not yet booked to another invoice.
2. **Through the pay page**: `pay(invoice, from, amount)`. The contract pulls exactly the invoice amount and closes the invoice in the same transaction, with the payer recorded on-chain.

Can clients send to a `W` address today? Protocol 30 is live on mainnet and testnet (Horizon reported `current_protocol_version: 30` for both on 15 Dec 2026), and [Freighter 5.52.0](https://github.com/stellar/freighter/releases/tag/5.52.0) (7 Nov 2026; the wallet is now called Varial) added "Send to muxed contract (W) addresses". Exchanges still have to add withdrawals to `W` addresses; until a client's exchange does, the pay page's `pay()` path works with any Stellar wallet.

The invoice text (who bills whom, for what) is never stored by Inlet. It travels inside the pay link, and its SHA-256 is the invoice's `ref_hash` on-chain. The pay page checks the text in the link against that fingerprint and warns the client if anyone edited it. There is no database.

## How to run

**Live on testnet: https://inlet-mauve.vercel.app**

- [/try](https://inlet-mauve.vercel.app/try): both sides on one screen. Pay as the client on the left and watch the freelancer's copy stamp itself PAID on the right, in about 4 seconds.
- [/book](https://inlet-mauve.vercel.app/book): sign up with a passkey (no wallet, no fees) and bill someone.

### One command, in a terminal

Needs Node 22.18 or newer.

```bash
npm install
npm run demo
```

It makes throwaway testnet accounts, gets a vault from the factory, opens two invoices, pays one through `pay()` and the other with a plain transfer to its `W` address, watches the chain for the transfer event, and records it. Part of a run from 15 Dec 2026, 01:14 UTC, against the verified-build contracts:

```
5. Client B pays #2 from a plain wallet: one transfer to the W address, no memo
   token event: 250.00 USDC to the vault, to_muxed_id = 2
   matched to invoice #2 4.0 s after client B pressed send
6. The freelancer records it; the contract checks the money is really in the vault
   #2: PaidExternal, payment tx c42aa0b7b881e6d1da01207d547ccc0404d8b0cdda93b4f073d740292288f09c
   vault holds 430.00 USDC, all of it matched to invoices
```

### The web app

```bash
npm install
cp apps/web/.env.example apps/web/.env.local   # optional, see below
npm run web                                     # http://localhost:3100
```

- `/try`: both sides of one payment side by side. It sets up test accounts and a sample invoice; pay on the left and watch the invoice on the right get stamped, about 4 to 6 seconds after you press send.
- `/book`: your invoice book. Sign up with a passkey, or use a test account kept in the browser. Create an invoice, copy its pay link, and withdraw what your paid invoices brought in.
- `/pay/<vault>/<id>`: what the client sees. Pay with Freighter, with a test account, or send from another wallet to the `W` address.
- `/r/<vault>/<id>`: a public receipt read from the contract, with the command to check it yourself. For a payment made to the `W` address, the receipt also checks that the recorded transaction really moved the invoice amount of that token to that invoice's address, and says so (or says it can't check a transaction older than the RPC's window).

When a transfer naming an open invoice reaches the vault, the book stamps that invoice paid as soon as the event is seen, then records it in the contract in the background.

### Passkey sign-up, no seed phrase, no fees

A freelancer can sign up with a passkey (fingerprint, face or device PIN). Inlet creates an OpenZeppelin smart account for it with the [Stellar Smart Account Kit](https://github.com/stellar/smart-account-kit), and that account owns the vault. The freelancer never holds XLM: `/api/relay` wraps each call the account has signed (`{ func, auth }`) in a transaction from a testnet sponsor account and pays the fee.

Asking for the passkey on every invoice would be tiring, and the book has to record transfers when they arrive. So at sign-up the passkey approves one more rule on the account: a key kept on this device may call this freelancer's vault, and no other contract, for 30 days. Measured on testnet with a virtual authenticator (15 Dec 2026):

| Step | Passkey prompts | Time |
|---|---|---|
| Sign up: wallet, vault, 30-day device rule | 1 to create the passkey, then 2 | 22.8 s |
| Create an invoice, detect a payment, record it | 0 | record lands 11.4 s after the client sends |
| Withdraw to the smart account | 1 | 4.1 s |

The account enforces the device rule (one contract, until it expires). Asking for the passkey on `withdraw` and `refund` is the app's choice: a rule cannot tell one vault function from another, so a stolen device key could still call them until the rule expires. The kit and the account contracts are unaudited, which is one more reason this stays on testnet.

The relayer only pays for Inlet's own traffic: deploying a smart account of the expected build, and calls on the factory, on vaults and on smart accounts of that build, at most 40 requests per address per 10 minutes. It never authorizes anything itself: a call is refused if any authorization entry uses source-account credentials (which the sponsor's signature would cover) or names the sponsor's own account, both in what the client sent and in the assembled transaction (`sponsorAuthRefusal` in `packages/core/src/relay.ts`, with tests). The resource fee is capped at 1 XLM. It uses `INLET_SPONSOR_SECRET` when set. Without it, it funds a fresh testnet account from Friendbot the first time it relays, so passkeys work from a clean clone.

### Test USDC

The test-USDC faucet needs the issuer's secret in `INLET_USDC_ISSUER_SECRET`. Without it, create invoices in XLM instead; everything else works the same.

![npm run demo: the whole flow on testnet, including a plain wallet transfer to a W address matched to its invoice in 4.0 s](docs/npm-run-demo.png)

## On-chain (testnet)

| What | ID |
|---|---|
| Factory | [`CDOH2XG6FKI5WXO7Q37CWNTLZQBKLA2BALTLNK2AG7C4SP4U7JTZEOXL`](https://stellar.expert/explorer/testnet/contract/CDOH2XG6FKI5WXO7Q37CWNTLZQBKLA2BALTLNK2AG7C4SP4U7JTZEOXL) |
| Factory WASM hash | `fe92fda5427c76bc7bf48c5ca5f589e16f6dad32c3aeea8fa56bf13d195b9a49` |
| Vault WASM hash | `a84525e57ae9139923e5c4ae68d7b47f16dbc383499f4ff31d8165833a9ddc5c` |
| Test USDC (SAC) | [`CCNTCBEZ6CMF6WXM53HZUM7S7ZATQGH4HXPYPYIRSOWQGWIWKHHMNPNI`](https://stellar.expert/explorer/testnet/contract/CCNTCBEZ6CMF6WXM53HZUM7S7ZATQGH4HXPYPYIRSOWQGWIWKHHMNPNI) |
| Demo vault | [`CBS6CRUGJN4AW3HNTKO7CFG4QNVD3HVM6XA3AART4H77LW7EW2F5JV5K`](https://stellar.expert/explorer/testnet/contract/CBS6CRUGJN4AW3HNTKO7CFG4QNVD3HVM6XA3AART4H77LW7EW2F5JV5K) |
| Invoice paid through `pay()` | [`0345ca81…ed9e`](https://stellar.expert/explorer/testnet/tx/0345ca81fad9f52d305d097146c626d7dfec6ecd5dbe1783d6905184d224ed9e) |
| Invoice paid by a plain transfer to its `W` address | [`c42aa0b7…f09c`](https://stellar.expert/explorer/testnet/tx/c42aa0b7b881e6d1da01207d547ccc0404d8b0cdda93b4f073d740292288f09c) |

### Verified build (SEP-55)

Both contracts on testnet were deployed from the files of release [v0.1.1](https://github.com/nurettebayosa/inlet/releases/tag/v0.1.1), which [`.github/workflows/release.yml`](.github/workflows/release.yml) built from that tag. Each WASM carries `source_repo=github:nurettebayosa/inlet` in its `contractmetav0` section and has its own GitHub build attestation. To check the factory yourself:

```bash
stellar contract fetch --id CDOH2XG6FKI5WXO7Q37CWNTLZQBKLA2BALTLNK2AG7C4SP4U7JTZEOXL --network testnet -o factory.wasm
sha256sum factory.wasm   # fe92fda5427c76bc7bf48c5ca5f589e16f6dad32c3aeea8fa56bf13d195b9a49
gh attestation verify factory.wasm --repo nurettebayosa/inlet
```

Without `gh`, `https://api.github.com/repos/nurettebayosa/inlet/attestations/sha256:<hash>` answers without a login. This shows which workflow run built the code on chain, from which commit. It is not an audit.

Everything is also in [`deployments/testnet.json`](deployments/testnet.json).

Testnet is wiped to its first ledger a few times a year. SDF's [network page](https://developers.stellar.org/docs/networks) lists no more resets for 2026 and announces each one at least two weeks ahead. After a reset, the IDs and transactions above no longer exist on chain; the v0.1.1 release files, their attestations and the hashes in this table still show which code ran.

![A public receipt: every line on the right is read from the vault contract, with the command to read the same record yourself](docs/public-receipt.png)

## Repository

```
contracts/inlet_vault     the vault: invoices, pay, record_external, refund, withdraw (Rust, soroban-sdk 30)
contracts/inlet_factory   one vault per owner, at an address derived from the owner
packages/core             W addresses, amounts, event parsing, operation builders, invoice text and hash (TypeScript)
apps/web                  Next.js app: invoice book, pay page, receipt, passkey sign-up, fee relayer, testnet faucet
scripts/demo.ts           the one-command demo
deployments/testnet.json  contract IDs and evidence transactions
```

## Tests

```bash
npm test          # TypeScript tests and web typecheck, then contract build and Rust tests
```

Rust tests need the [Stellar CLI](https://developers.stellar.org/docs/tools/cli/stellar-cli) (30.x) and the `wasm32v1-none` target, because the factory tests deploy the built vault WASM.

- 23 vault tests: both payment paths, auth, wrong, late and double payments, a direct transfer to the `W` address carrying `to_muxed_id`, one deposit unable to settle two invoices, a muxed payer refused where a plain address is required, paging through 120 invoices, and a property test that booked funds never exceed the vault's balance whatever sequence of calls is made.
- 4 factory tests: ownership, one vault per owner, predicted address, signature required.
- 29 TypeScript tests, including parsing events captured from the testnet vault, and the relayer refusing authorization entries that would make its sponsor account sign or pay (with a real passkey entry from testnet that it must let through).
- The suites were checked by breaking the code on purpose: disabling the funds check in `record_external` fails 3 tests; flipping the byte order of the invoice id in `W` addresses fails 3; letting source-account entries through the relayer fails 2.

## Design decisions and limits

- **`record_external` is owner-only.** A contract cannot read events, so it cannot see which `W` address a transfer named. It checks the money is in the vault and not yet booked; the owner (in practice the freelancer's book, automatically) says which invoice it belongs to, and anyone can verify that against the transfer event. Opening this call to anyone would let a stranger attach one client's payment to another invoice.
- **Booked funds.** The vault keeps, per token, the total of settled invoices minus what has left. Only booked money can be withdrawn or refunded, so a stray deposit is never swept into an invoice by accident.
- **Standard tokens only.** The vault books the invoice amount on `pay()` without measuring what arrived, so a token that takes a fee on transfer would book more than it holds. The book only offers Stellar Asset Contract tokens, and the pay page refuses an invoice in any token it does not recognise: an unknown "token" is a contract that would run inside the payer's signed call.
- **Only Inlet vaults get a pay page or a receipt.** Any contract can answer `invoice()` with "Paid", so both pages first check that the factory's vault for the owner the contract reports is that same address. A look-alike contract gets a warning instead of a receipt or a pay button.
- **Muxed addresses never key storage.** Invoices are keyed by `u64`, as CAP-84 requires.
- **No upgrade path.** Neither contract has an upgrade or admin function. A fix means a new release, a new factory and new vaults; the old factory and its vaults keep working on-chain, but the app serves only the current factory's vaults (see `history` in `deployments/testnet.json`).
- **Unbooked funds stay put.** Money that reaches a vault without settling an invoice (a stray or partial transfer) is never booked, so `withdraw` and `refund` can't move it. That protects invoices from being settled by accident, but there is no exit for such funds in this version.
- **Storage lifetime.** Every write extends the vault's entries to about 120 days, once they fall under about 30 days left. A vault nobody touches for longer than that is archived by the network and has to be restored before use.
- **Event window.** The book watches through RPC `getEvents`. Live, it starts 2000 ledgers back (about 2.8 hours), so a payment stamps within seconds. Behind that, a slower catch-up covers the gap since this device last had the book open, so a client who paid while the book was closed is still found (tested: found 10 s after reopening). On a device that has never opened the book, the catch-up starts at the oldest ledger the RPC keeps (about 7 days on the public testnet RPC), and that scan can take several minutes because the RPC throttles long scans. A payment older than the RPC's window still shows in the contract once recorded, but the book will not find it on its own.
- **Keys in the browser.** The test-account option and the passkey wallet's 30-day device key both live in `localStorage`. That is fine for testnet and wrong for real money.
- **Opening a passkey's book on a new browser.** There the Smart Account Kit asks the public wallet indexer (Mercury) how the wallet was created, and refuses a wallet it cannot verify. On 17 Dec 2026 the testnet indexer returned Inlet's wallets with `missing_birth`, so a second browser could not open the book. `/api/indexer` now passes Mercury through and fills in only that record: the deployment transaction, found in the fee sponsor's history on Horizon (a `CreateContractV2` from the kit's deployer with salt `sha256(credential id)`). The kit still fetches that transaction and checks it, so a wrong record cannot open a wallet: we tested one with a deliberately wrong transaction, and the book stayed closed (`fillBirths` in `packages/core/src/birth.ts`, with tests).

## Not built yet

- A spending policy on the device rule, so a stolen device key cannot withdraw.
- Cash-out through a SEP-24 anchor.
- Mainnet and Circle USDC.
- Webhooks for accounting tools.

## Built during Full Orbit

All of this repository was written during the hackathon. The first commit is `94e7b2a` at 14 Dec 2026, 16:49 UTC, after submissions opened (14 Dec, 16:00 UTC); `git log --reverse` shows the whole history. The contracts were deployed from the attested release v0.1.1 (see [Verified build](#verified-build-sep-55)).

## Credits

- Fonts: [Schibsted Grotesk](https://github.com/schibsted/schibsted-grotesk) and [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono), both SIL Open Font License 1.1; the licence texts ship next to the font files in `apps/web/app/fonts/`.
- The logo, the stamp and every icon are drawn in code for this project. No stock or generated images.
- Dependencies: the 94 packages the web app ships with are MIT, ISC, Apache-2.0 or BSD-3-Clause, except `caniuse-lite` (browser support data used by the build), which is CC-BY-4.0 by [caniuse.com](https://caniuse.com). Checked 17 Dec 2026 from each package's own `package.json`.

## License

Apache-2.0
