# Inlet

A pay-in address for every invoice, from one Stellar contract.

Inlet is for freelancers who bill clients abroad from countries where card processors don't serve them. Each invoice gets its own Stellar address (a CAP-84 muxed contract address, `W…`). The client pays USDC to that address from any wallet that supports Protocol 30, with no memo to forget. The invoice then marks itself paid.

> Status: in active development for Stellar Hacks: Full Orbit. Testnet only. This README is updated as each part lands; anything not yet built is listed under "Not built yet".

## How it works

1. The freelancer has a vault contract. They create an invoice in it (token, amount, due date).
2. The invoice's pay-in address is the vault's contract ID with the invoice number multiplexed in: `W = vault ‖ invoice_id`.
3. The client pays in one of two ways:
   - **Direct**: a standard SAC `transfer` to the `W` address. The token contract emits a `transfer` event carrying `to_muxed_id`, which identifies the invoice. No memo.
   - **Through the vault**: calling `pay(invoice, from, amount)`. The contract pulls the funds and marks the invoice paid on-chain in the same transaction.
4. For direct payments, the owner settles the invoice with `record_external`. The contract only accepts it if the vault actually holds that many unaccounted tokens.

## Not built yet

- Web app, indexer, one-command demo, passkey sign-in, cash-out.

## License

Apache-2.0
