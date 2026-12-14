#![no_std]
//! Inlet vault: one contract per freelancer, one pay-in address per invoice.
//!
//! An invoice's pay-in address is this contract's ID with the invoice number
//! multiplexed in (a CAP-84 `W...` address). A client can pay it in two ways:
//!
//! * **Direct**: a plain token `transfer` to the `W` address. The token emits a
//!   `transfer` event whose data carries `to_muxed_id = invoice id`, so the
//!   payment is matched without a memo. The owner then calls
//!   [`InletVault::record_external`], which only succeeds if the vault really
//!   holds that many tokens that no other invoice has claimed.
//! * **Through the vault**: [`InletVault::pay`] pulls the funds from the payer
//!   and marks the invoice paid in the same transaction.
//!
//! The vault keeps a per-token `booked` total: the sum of settled invoices
//! minus what has left the vault. `booked <= balance` always holds, and only
//! booked funds can be withdrawn or refunded.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, BytesN,
    Env, MuxedAddress, Vec,
};

/// Most invoices returned by one [`InletVault::invoices`] call.
pub const PAGE_MAX: u32 = 50;

/// About 30 days of ledgers at 5 s each.
const TTL_THRESHOLD: u32 = 30 * 17_280;
/// About 120 days of ledgers.
const TTL_EXTEND_TO: u32 = 120 * 17_280;

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Status {
    Open,
    /// Paid through [`InletVault::pay`]; the payer is known on-chain.
    Paid,
    /// Paid by a direct transfer to the invoice's `W` address and settled by
    /// the owner with [`InletVault::record_external`].
    PaidExternal,
    Cancelled,
    Refunded,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Invoice {
    pub token: Address,
    pub amount: i128,
    /// Ledger timestamp (seconds) after which `pay` is refused. 0 = no due date.
    pub due: u64,
    /// Hash of the off-chain invoice document (line items, client name).
    pub ref_hash: BytesN<32>,
    pub status: Status,
    pub payer: Option<Address>,
    /// Hash of the direct-payment transaction, for `PaidExternal` invoices.
    pub external_tx: Option<BytesN<32>>,
    /// Ledger sequence at which the invoice was settled. 0 while open.
    pub settled_ledger: u32,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Owner,
    /// Number of invoices created so far; ids run 1..=count.
    Count,
    Invoice(u64),
    Booked(Address),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    InvoiceNotFound = 2,
    InvalidAmount = 3,
    NotOpen = 4,
    WrongAmount = 5,
    PastDue = 6,
    /// The vault does not hold enough unclaimed tokens to settle this invoice.
    FundsNotReceived = 7,
    /// Only settled (booked) funds can leave the vault.
    InsufficientBooked = 8,
    NotSettled = 9,
}

#[contractevent(topics = ["invoice_created"])]
pub struct InvoiceCreated {
    #[topic]
    pub id: u64,
    pub token: Address,
    pub amount: i128,
    pub due: u64,
}

#[contractevent(topics = ["invoice_paid"])]
pub struct InvoicePaid {
    #[topic]
    pub id: u64,
    pub token: Address,
    pub amount: i128,
    pub payer: Option<Address>,
    pub external_tx: Option<BytesN<32>>,
}

#[contractevent(topics = ["invoice_cancelled"])]
pub struct InvoiceCancelled {
    #[topic]
    pub id: u64,
}

#[contractevent(topics = ["invoice_refunded"])]
pub struct InvoiceRefunded {
    #[topic]
    pub id: u64,
    pub to: MuxedAddress,
    pub amount: i128,
}

#[contractevent(topics = ["withdrawn"])]
pub struct Withdrawn {
    #[topic]
    pub token: Address,
    pub to: MuxedAddress,
    pub amount: i128,
}

#[contract]
pub struct InletVault;

#[contractimpl]
impl InletVault {
    pub fn __constructor(env: Env, owner: Address) {
        env.storage().instance().set(&DataKey::Owner, &owner);
    }

    pub fn owner(env: Env) -> Address {
        read_owner(&env)
    }

    /// Opens the next invoice and returns its id (1, 2, 3, ...). Its pay-in
    /// address is this contract's ID muxed with that id.
    pub fn create_invoice(
        env: Env,
        token: Address,
        amount: i128,
        due: u64,
        ref_hash: BytesN<32>,
    ) -> Result<u64, Error> {
        read_owner(&env).require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let id = Self::invoice_count(env.clone()) + 1;
        env.storage().instance().set(&DataKey::Count, &id);
        let invoice = Invoice {
            token: token.clone(),
            amount,
            due,
            ref_hash,
            status: Status::Open,
            payer: None,
            external_tx: None,
            settled_ledger: 0,
        };
        write_invoice(&env, id, &invoice);
        bump_instance(&env);
        InvoiceCreated { id, token, amount, due }.publish(&env);
        Ok(id)
    }

    pub fn invoice_count(env: Env) -> u64 {
        env.storage().instance().get(&DataKey::Count).unwrap_or(0)
    }

    /// Up to `limit` invoices (capped at [`PAGE_MAX`]) starting at id `start`,
    /// newest last. Lets a dashboard page through every invoice straight from
    /// the contract, with no indexer.
    pub fn invoices(env: Env, start: u64, limit: u32) -> Vec<(u64, Invoice)> {
        let mut out = Vec::new(&env);
        let count = Self::invoice_count(env.clone());
        let mut id = if start == 0 { 1 } else { start };
        let limit = limit.min(PAGE_MAX);
        while id <= count && out.len() < limit {
            if let Ok(inv) = read_invoice(&env, id) {
                out.push_back((id, inv));
            }
            id += 1;
        }
        out
    }

    /// Pays invoice `id` in full from `from` and settles it in one step.
    pub fn pay(env: Env, id: u64, from: Address, amount: i128) -> Result<(), Error> {
        from.require_auth();
        let mut invoice = read_invoice(&env, id)?;
        if invoice.status != Status::Open {
            return Err(Error::NotOpen);
        }
        if amount != invoice.amount {
            return Err(Error::WrongAmount);
        }
        if invoice.due != 0 && env.ledger().timestamp() > invoice.due {
            return Err(Error::PastDue);
        }
        let vault = env.current_contract_address();
        token::TokenClient::new(&env, &invoice.token).transfer(&from, &MuxedAddress::from(&vault), &amount);
        add_booked(&env, &invoice.token, amount);

        invoice.status = Status::Paid;
        invoice.payer = Some(from.clone());
        invoice.settled_ledger = env.ledger().sequence();
        write_invoice(&env, id, &invoice);
        InvoicePaid { id, token: invoice.token, amount, payer: Some(from), external_tx: None }
            .publish(&env);
        Ok(())
    }

    /// Settles invoice `id` after a direct transfer to its `W` address.
    ///
    /// The owner points at the payment transaction, and the contract checks
    /// that the vault holds at least `invoice.amount` tokens not yet booked to
    /// another invoice. It cannot read events on-chain, so it cannot check
    /// that the transfer carried this invoice's muxed id; anyone can check
    /// that off-chain from `external_tx`.
    pub fn record_external(env: Env, id: u64, external_tx: BytesN<32>) -> Result<(), Error> {
        read_owner(&env).require_auth();
        let mut invoice = read_invoice(&env, id)?;
        if invoice.status != Status::Open {
            return Err(Error::NotOpen);
        }
        let balance = token::TokenClient::new(&env, &invoice.token)
            .balance(&env.current_contract_address());
        let unbooked = balance - booked(&env, &invoice.token);
        if unbooked < invoice.amount {
            return Err(Error::FundsNotReceived);
        }
        add_booked(&env, &invoice.token, invoice.amount);

        invoice.status = Status::PaidExternal;
        invoice.external_tx = Some(external_tx.clone());
        invoice.settled_ledger = env.ledger().sequence();
        write_invoice(&env, id, &invoice);
        InvoicePaid {
            id,
            token: invoice.token,
            amount: invoice.amount,
            payer: None,
            external_tx: Some(external_tx),
        }
        .publish(&env);
        Ok(())
    }

    /// Cancels an open invoice. Funds sent to it afterwards stay unbooked.
    pub fn cancel(env: Env, id: u64) -> Result<(), Error> {
        read_owner(&env).require_auth();
        let mut invoice = read_invoice(&env, id)?;
        if invoice.status != Status::Open {
            return Err(Error::NotOpen);
        }
        invoice.status = Status::Cancelled;
        write_invoice(&env, id, &invoice);
        InvoiceCancelled { id }.publish(&env);
        Ok(())
    }

    /// Returns a settled invoice's full amount to `to`.
    pub fn refund(env: Env, id: u64, to: MuxedAddress) -> Result<(), Error> {
        read_owner(&env).require_auth();
        let mut invoice = read_invoice(&env, id)?;
        if invoice.status != Status::Paid && invoice.status != Status::PaidExternal {
            return Err(Error::NotSettled);
        }
        sub_booked(&env, &invoice.token, invoice.amount)?;
        token::TokenClient::new(&env, &invoice.token).transfer(
            &env.current_contract_address(),
            &to,
            &invoice.amount,
        );
        invoice.status = Status::Refunded;
        write_invoice(&env, id, &invoice);
        InvoiceRefunded { id, to, amount: invoice.amount }.publish(&env);
        Ok(())
    }

    /// Sends booked funds out of the vault. `to` may itself be a muxed address,
    /// such as an exchange or anchor deposit address.
    pub fn withdraw(env: Env, token: Address, to: MuxedAddress, amount: i128) -> Result<(), Error> {
        read_owner(&env).require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        sub_booked(&env, &token, amount)?;
        token::TokenClient::new(&env, &token).transfer(&env.current_contract_address(), &to, &amount);
        Withdrawn { token, to, amount }.publish(&env);
        Ok(())
    }

    pub fn invoice(env: Env, id: u64) -> Result<Invoice, Error> {
        read_invoice(&env, id)
    }

    /// Settled funds of `token` currently held for the owner.
    pub fn booked(env: Env, token: Address) -> i128 {
        booked(&env, &token)
    }
}

fn read_owner(env: &Env) -> Address {
    env.storage().instance().get(&DataKey::Owner).unwrap()
}

fn bump_instance(env: &Env) {
    env.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn read_invoice(env: &Env, id: u64) -> Result<Invoice, Error> {
    let key = DataKey::Invoice(id);
    let invoice = env.storage().persistent().get(&key).ok_or(Error::InvoiceNotFound)?;
    env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
    Ok(invoice)
}

fn write_invoice(env: &Env, id: u64, invoice: &Invoice) {
    let key = DataKey::Invoice(id);
    env.storage().persistent().set(&key, invoice);
    env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn booked(env: &Env, token: &Address) -> i128 {
    env.storage().persistent().get(&DataKey::Booked(token.clone())).unwrap_or(0)
}

fn add_booked(env: &Env, token: &Address, amount: i128) {
    let key = DataKey::Booked(token.clone());
    let next = booked(env, token).checked_add(amount).unwrap();
    env.storage().persistent().set(&key, &next);
    env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn sub_booked(env: &Env, token: &Address, amount: i128) -> Result<(), Error> {
    let current = booked(env, token);
    if amount > current {
        return Err(Error::InsufficientBooked);
    }
    let key = DataKey::Booked(token.clone());
    env.storage().persistent().set(&key, &(current - amount));
    env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
    Ok(())
}

#[cfg(test)]
mod test;
