#![cfg(test)]
extern crate std;

use super::*;
use proptest::prelude::*;
use soroban_sdk::{
    testutils::{Address as _, Events as _, Ledger as _, MuxedAddress as _},
    token::{StellarAssetClient, TokenClient},
    xdr, BytesN, Env, IntoVal, MuxedAddress, Symbol, Val, Vec,
};

struct Setup {
    env: Env,
    owner: Address,
    client_addr: Address,
    token: Address,
    vault: Address,
}

impl Setup {
    fn new() -> Self {
        let env = Env::default();
        env.mock_all_auths();
        let owner = Address::generate(&env);
        let client_addr = Address::generate(&env);
        let issuer = Address::generate(&env);
        let token = env.register_stellar_asset_contract_v2(issuer).address();
        StellarAssetClient::new(&env, &token).mint(&client_addr, &1_000_000_000_000);
        let vault = env.register(InletVault, (owner.clone(),));
        Setup { env, owner, client_addr, token, vault }
    }

    fn vault(&self) -> InletVaultClient<'_> {
        InletVaultClient::new(&self.env, &self.vault)
    }

    fn token(&self) -> TokenClient<'_> {
        TokenClient::new(&self.env, &self.token)
    }

    fn hash(&self, b: u8) -> BytesN<32> {
        BytesN::from_array(&self.env, &[b; 32])
    }

    /// Opens the next invoice and checks it got the id the test expects.
    fn open(&self, id: u64, amount: i128) {
        let got = self.vault().create_invoice(&self.token, &amount, &0, &self.hash(1));
        assert_eq!(got, id);
    }

    /// The invoice's pay-in address: the vault's ID with `id` multiplexed in.
    fn pay_in(&self, id: u64) -> MuxedAddress {
        MuxedAddress::new(self.vault.clone(), id)
    }

    fn send_direct(&self, id: u64, amount: i128) {
        self.token().transfer(&self.client_addr, &self.pay_in(id), &amount);
    }
}

#[test]
fn pay_settles_invoice_and_books_funds() {
    let s = Setup::new();
    s.open(1, 250_0000000);
    s.vault().pay(&1, &s.client_addr, &250_0000000);

    let inv = s.vault().invoice(&1);
    assert_eq!(inv.status, Status::Paid);
    assert_eq!(inv.payer, Some(s.client_addr.clone()));
    assert!(inv.external_tx.is_none());
    assert_eq!(s.token().balance(&s.vault), 250_0000000);
    assert_eq!(s.vault().booked(&s.token), 250_0000000);
}

#[test]
fn pay_emits_invoice_paid_event() {
    let s = Setup::new();
    s.open(1, 10);
    s.vault().pay(&1, &s.client_addr, &10);
    let events = s.env.events().all().filter_by_contract(&s.vault);
    let last = events.events().last().unwrap();
    let xdr::ContractEventBody::V0(body) = &last.body;
    assert_eq!(
        body.topics[0],
        xdr::ScVal::Symbol(xdr::ScSymbol("invoice_paid".try_into().unwrap()))
    );
    assert_eq!(body.topics[1], xdr::ScVal::U64(1));
}

#[test]
fn pay_requires_payer_auth() {
    let s = Setup::new();
    s.open(1, 10);
    s.vault().pay(&1, &s.client_addr, &10);
    let auths = s.env.auths();
    assert_eq!(auths[0].0, s.client_addr);
}

#[test]
fn pay_rejects_wrong_amount() {
    let s = Setup::new();
    s.open(1, 100);
    assert_eq!(s.vault().try_pay(&1, &s.client_addr, &99), Err(Ok(Error::WrongAmount)));
    assert_eq!(s.vault().try_pay(&1, &s.client_addr, &101), Err(Ok(Error::WrongAmount)));
}

#[test]
fn pay_rejects_second_payment() {
    let s = Setup::new();
    s.open(1, 100);
    s.vault().pay(&1, &s.client_addr, &100);
    assert_eq!(s.vault().try_pay(&1, &s.client_addr, &100), Err(Ok(Error::NotOpen)));
    assert_eq!(s.token().balance(&s.vault), 100);
}

#[test]
fn pay_rejects_after_due_date() {
    let s = Setup::new();
    s.env.ledger().set_timestamp(1_000);
    s.vault().create_invoice(&s.token, &100, &2_000, &s.hash(1));
    s.env.ledger().set_timestamp(2_001);
    assert_eq!(s.vault().try_pay(&1, &s.client_addr, &100), Err(Ok(Error::PastDue)));
}

#[test]
fn pay_rejects_unknown_invoice() {
    let s = Setup::new();
    assert_eq!(s.vault().try_pay(&42, &s.client_addr, &1), Err(Ok(Error::InvoiceNotFound)));
}

#[test]
fn create_rejects_non_positive_amount_and_keeps_numbering() {
    let s = Setup::new();
    s.open(1, 100);
    assert_eq!(
        s.vault().try_create_invoice(&s.token, &0, &0, &s.hash(2)),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(
        s.vault().try_create_invoice(&s.token, &-5, &0, &s.hash(2)),
        Err(Ok(Error::InvalidAmount))
    );
    // Failed attempts do not use up an id.
    s.open(2, 7);
    assert_eq!(s.vault().invoice_count(), 2);
}

#[test]
fn invoices_pages_through_every_invoice() {
    let s = Setup::new();
    assert_eq!(s.vault().invoices(&0, &10).len(), 0);
    for id in 1..=120u64 {
        s.open(id, id as i128);
    }
    let first = s.vault().invoices(&0, &10);
    assert_eq!(first.len(), 10);
    assert_eq!(first.get(0).unwrap().0, 1);
    assert_eq!(first.get(9).unwrap().0, 10);
    // Limit is capped.
    let big = s.vault().invoices(&1, &1000);
    assert_eq!(big.len(), PAGE_MAX);
    // Walking pages visits every id exactly once.
    let mut next = 1u64;
    let mut seen = 0u64;
    loop {
        let page = s.vault().invoices(&next, &PAGE_MAX);
        if page.is_empty() {
            break;
        }
        for (id, inv) in page.iter() {
            seen += 1;
            assert_eq!(id, seen);
            assert_eq!(inv.amount, id as i128);
        }
        next = page.last().unwrap().0 + 1;
    }
    assert_eq!(seen, 120);
}

#[test]
fn create_requires_owner_auth() {
    let s = Setup::new();
    s.open(1, 100);
    let auths = s.env.auths();
    assert_eq!(auths[0].0, s.owner);
}

#[test]
fn create_without_auth_fails() {
    let env = Env::default();
    let owner = Address::generate(&env);
    let token = Address::generate(&env);
    let vault = env.register(InletVault, (owner,));
    let c = InletVaultClient::new(&env, &vault);
    let h = BytesN::from_array(&env, &[0; 32]);
    assert!(c.try_create_invoice(&token, &10, &0, &h).is_err());
}

#[test]
fn direct_transfer_to_w_address_carries_invoice_id() {
    let s = Setup::new();
    s.open(1, 12_345);
    s.send_direct(1, 12_345);

    // The token's transfer event names the invoice in `to_muxed_id`.
    // (Read events first: `events().all()` only covers the last invocation.)
    let events = s.env.events().all().filter_by_contract(&s.token);
    let last = events.events().last().unwrap();
    let xdr::ContractEventBody::V0(body) = &last.body;
    let xdr::ScVal::Map(Some(map)) = &body.data else { panic!("expected map data") };
    let muxed = map
        .iter()
        .find(|e| e.key == xdr::ScVal::Symbol(xdr::ScSymbol("to_muxed_id".try_into().unwrap())))
        .expect("to_muxed_id present");
    assert_eq!(muxed.val, xdr::ScVal::U64(1));
    // The funds land in the vault's single balance, and the invoice stays
    // open until the owner records it.
    assert_eq!(s.token().balance(&s.vault), 12_345);
    assert_eq!(s.vault().invoice(&1).status, Status::Open);
}

#[test]
fn record_external_settles_after_funds_arrive() {
    let s = Setup::new();
    s.open(1, 500);
    s.send_direct(1, 500);
    s.vault().record_external(&1, &s.hash(0xab));

    let inv = s.vault().invoice(&1);
    assert_eq!(inv.status, Status::PaidExternal);
    assert_eq!(inv.external_tx, Some(s.hash(0xab)));
    assert!(inv.payer.is_none());
    assert_eq!(s.vault().booked(&s.token), 500);
}

#[test]
fn record_external_refuses_without_funds() {
    let s = Setup::new();
    s.open(1, 500);
    assert_eq!(
        s.vault().try_record_external(&1, &s.hash(1)),
        Err(Ok(Error::FundsNotReceived))
    );
    s.send_direct(1, 499);
    assert_eq!(
        s.vault().try_record_external(&1, &s.hash(1)),
        Err(Ok(Error::FundsNotReceived))
    );
}

#[test]
fn one_payment_cannot_settle_two_invoices() {
    let s = Setup::new();
    s.open(1, 300);
    s.open(2, 300);
    s.send_direct(1, 300);
    s.vault().record_external(&1, &s.hash(1));
    assert_eq!(
        s.vault().try_record_external(&2, &s.hash(1)),
        Err(Ok(Error::FundsNotReceived))
    );
}

#[test]
fn record_external_requires_owner_auth() {
    let s = Setup::new();
    s.open(1, 10);
    s.send_direct(1, 10);
    s.vault().record_external(&1, &s.hash(1));
    assert_eq!(s.env.auths()[0].0, s.owner);
}

#[test]
fn withdraw_only_booked_funds() {
    let s = Setup::new();
    s.open(1, 100);
    s.vault().pay(&1, &s.client_addr, &100);
    s.send_direct(2, 50); // arrives for an invoice that was never opened: unbooked

    let to = MuxedAddress::new(Address::generate(&s.env), 1);
    assert_eq!(
        s.vault().try_withdraw(&s.token, &to, &101),
        Err(Ok(Error::InsufficientBooked))
    );
    assert_eq!(s.vault().try_withdraw(&s.token, &to, &0), Err(Ok(Error::InvalidAmount)));
    s.vault().withdraw(&s.token, &to, &100);
    assert_eq!(s.vault().booked(&s.token), 0);
    assert_eq!(s.token().balance(&s.vault), 50);
    assert_eq!(s.token().balance(&to.address()), 100);
}

#[test]
fn withdraw_to_muxed_address_keeps_its_id_in_the_event() {
    let s = Setup::new();
    s.open(1, 100);
    s.vault().pay(&1, &s.client_addr, &100);
    let exchange = Address::generate(&s.env);
    let deposit = MuxedAddress::new(exchange.clone(), 777);
    s.vault().withdraw(&s.token, &deposit, &100);

    let events = s.env.events().all().filter_by_contract(&s.token);
    let transfer = events.events().last().unwrap();
    let xdr::ContractEventBody::V0(body) = &transfer.body;
    let xdr::ScVal::Map(Some(map)) = &body.data else { panic!("expected map data") };
    assert!(map.iter().any(|e| e.val == xdr::ScVal::U64(777)));
    assert_eq!(s.token().balance(&exchange), 100);
}

#[test]
fn refund_returns_full_amount() {
    let s = Setup::new();
    s.open(1, 100);
    s.vault().pay(&1, &s.client_addr, &100);
    let before = s.token().balance(&s.client_addr);
    s.vault().refund(&1, &MuxedAddress::from(&s.client_addr));
    assert_eq!(s.vault().invoice(&1).status, Status::Refunded);
    assert_eq!(s.token().balance(&s.client_addr), before + 100);
    assert_eq!(s.vault().booked(&s.token), 0);
    assert_eq!(
        s.vault().try_refund(&1, &MuxedAddress::from(&s.client_addr)),
        Err(Ok(Error::NotSettled))
    );
}

#[test]
fn refund_open_invoice_fails() {
    let s = Setup::new();
    s.open(1, 100);
    assert_eq!(
        s.vault().try_refund(&1, &MuxedAddress::from(&s.client_addr)),
        Err(Ok(Error::NotSettled))
    );
}

#[test]
fn cancel_blocks_payment() {
    let s = Setup::new();
    s.open(1, 100);
    s.vault().cancel(&1);
    assert_eq!(s.vault().invoice(&1).status, Status::Cancelled);
    assert_eq!(s.vault().try_pay(&1, &s.client_addr, &100), Err(Ok(Error::NotOpen)));
    assert_eq!(s.vault().try_cancel(&1), Err(Ok(Error::NotOpen)));
}

#[test]
fn muxed_address_is_rejected_where_a_plain_address_is_expected() {
    // CAP-84: a `W...` address converts to `MuxedAddress` but not to `Address`.
    // `pay` takes the payer as `Address`, so a muxed payer must not get through.
    let s = Setup::new();
    s.open(1, 100);
    let muxed_payer = MuxedAddress::new(s.client_addr.clone(), 5);
    let args: Vec<Val> = (1u64, muxed_payer, 100i128).into_val(&s.env);
    let res = s.env.try_invoke_contract::<(), Error>(
        &s.vault,
        &Symbol::new(&s.env, "pay"),
        args,
    );
    assert!(res.is_err());
    assert_eq!(s.vault().invoice(&1).status, Status::Open);
}

#[derive(Debug, Clone)]
enum Op {
    Open(u8, i64),
    Pay(u8),
    Direct(u8, i64),
    Record(u8),
    Withdraw(i64),
    Refund(u8),
    Cancel(u8),
}

fn op() -> impl Strategy<Value = Op> {
    prop_oneof![
        (0u8..6, 1i64..1_000).prop_map(|(i, a)| Op::Open(i, a)),
        (0u8..6).prop_map(Op::Pay),
        (0u8..6, 1i64..1_000).prop_map(|(i, a)| Op::Direct(i, a)),
        (0u8..6).prop_map(Op::Record),
        (1i64..2_000).prop_map(Op::Withdraw),
        (0u8..6).prop_map(Op::Refund),
        (0u8..6).prop_map(Op::Cancel),
    ]
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(64))]

    /// Whatever the owner and clients do, booked funds never exceed what the
    /// vault holds, and the vault's balance always equals everything that came
    /// in minus everything that left.
    #[test]
    fn booked_never_exceeds_balance(ops in proptest::collection::vec(op(), 1..25)) {
        let s = Setup::new();
        let to = Address::generate(&s.env);
        let mut came_in: i128 = 0;
        let mut went_out: i128 = 0;
        for o in ops {
            match o {
                Op::Open(i, a) => { let _ = s.vault().try_create_invoice(&s.token, &(a as i128), &0, &s.hash(i)); }
                Op::Pay(i) => {
                    if let Ok(inv) = s.vault().try_invoice(&(i as u64)) {
                        let inv = inv.unwrap();
                        if s.vault().try_pay(&(i as u64), &s.client_addr, &inv.amount).is_ok() { came_in += inv.amount; }
                    }
                }
                Op::Direct(i, a) => { s.send_direct(i as u64, a as i128); came_in += a as i128; }
                Op::Record(i) => { let _ = s.vault().try_record_external(&(i as u64), &s.hash(i)); }
                Op::Withdraw(a) => {
                    if s.vault().try_withdraw(&s.token, &MuxedAddress::from(&to), &(a as i128)).is_ok() { went_out += a as i128; }
                }
                Op::Refund(i) => {
                    if let Ok(Ok(inv)) = s.vault().try_invoice(&(i as u64)) {
                        if s.vault().try_refund(&(i as u64), &MuxedAddress::from(&to)).is_ok() { went_out += inv.amount; }
                    }
                }
                Op::Cancel(i) => { let _ = s.vault().try_cancel(&(i as u64)); }
            }
            let balance = s.token().balance(&s.vault);
            let booked = s.vault().booked(&s.token);
            prop_assert!(booked >= 0);
            prop_assert!(booked <= balance, "booked {} > balance {}", booked, balance);
            prop_assert_eq!(balance, came_in - went_out);
        }
    }
}
