#![cfg(test)]
extern crate std;

use super::*;
use soroban_sdk::{testutils::Address as _, Env};

mod vault {
    soroban_sdk::contractimport!(file = "../../target/wasm32v1-none/release/inlet_vault.wasm");
}

fn setup() -> (Env, InletFactoryClient<'static>) {
    let env = Env::default();
    env.mock_all_auths();
    let hash = env.deployer().upload_contract_wasm(vault::WASM);
    let id = env.register(InletFactory, (hash,));
    let client = InletFactoryClient::new(&env, &id);
    (env, client)
}

#[test]
fn creates_a_vault_owned_by_the_caller() {
    let (env, f) = setup();
    let owner = Address::generate(&env);
    let predicted = f.vault_address(&owner);
    assert_eq!(f.vault_of(&owner), None);

    let vault = f.create_vault(&owner);
    assert_eq!(env.auths()[0].0, owner);
    assert_eq!(vault, predicted);
    assert_eq!(f.vault_of(&owner), Some(vault.clone()));
    assert_eq!(vault::Client::new(&env, &vault).owner(), owner);
}

#[test]
fn one_vault_per_owner() {
    let (env, f) = setup();
    let owner = Address::generate(&env);
    f.create_vault(&owner);
    assert_eq!(f.try_create_vault(&owner), Err(Ok(Error::AlreadyHasVault)));
}

#[test]
fn different_owners_get_different_vaults() {
    let (env, f) = setup();
    let a = f.create_vault(&Address::generate(&env));
    let b = f.create_vault(&Address::generate(&env));
    assert_ne!(a, b);
}

#[test]
fn create_vault_needs_the_owner_signature() {
    let env = Env::default();
    let hash = env.deployer().upload_contract_wasm(vault::WASM);
    let id = env.register(InletFactory, (hash,));
    let f = InletFactoryClient::new(&env, &id);
    assert!(f.try_create_vault(&Address::generate(&env)).is_err());
}
