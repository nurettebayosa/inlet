#![no_std]
//! Inlet factory: deploys one vault per freelancer and remembers where it is.
//!
//! The vault address is derived from the owner's address, so it is the same
//! no matter who submits the transaction, and a second vault for the same
//! owner cannot be created.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, xdr::ToXdr, Address,
    BytesN, Env,
};

const TTL_THRESHOLD: u32 = 30 * 17_280;
const TTL_EXTEND_TO: u32 = 120 * 17_280;

#[contracttype]
#[derive(Clone)]
enum DataKey {
    VaultWasm,
    VaultOf(Address),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    AlreadyHasVault = 1,
}

#[contractevent(topics = ["vault_created"])]
pub struct VaultCreated {
    #[topic]
    pub owner: Address,
    pub vault: Address,
}

#[contract]
pub struct InletFactory;

#[contractimpl]
impl InletFactory {
    pub fn __constructor(env: Env, vault_wasm_hash: BytesN<32>) {
        env.storage().instance().set(&DataKey::VaultWasm, &vault_wasm_hash);
    }

    /// Deploys a vault owned by `owner`. The owner signs, so nobody can open a
    /// vault in someone else's name.
    pub fn create_vault(env: Env, owner: Address) -> Result<Address, Error> {
        owner.require_auth();
        let key = DataKey::VaultOf(owner.clone());
        if env.storage().persistent().has(&key) {
            return Err(Error::AlreadyHasVault);
        }
        let wasm: BytesN<32> = env.storage().instance().get(&DataKey::VaultWasm).unwrap();
        let vault = env
            .deployer()
            .with_current_contract(salt(&env, &owner))
            .deploy_v2(wasm, (owner.clone(),));
        env.storage().persistent().set(&key, &vault);
        env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        env.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
        VaultCreated { owner, vault: vault.clone() }.publish(&env);
        Ok(vault)
    }

    pub fn vault_of(env: Env, owner: Address) -> Option<Address> {
        env.storage().persistent().get(&DataKey::VaultOf(owner))
    }

    /// Where `owner`'s vault is or will be, before it exists.
    pub fn vault_address(env: Env, owner: Address) -> Address {
        env.deployer().with_current_contract(salt(&env, &owner)).deployed_address()
    }

    pub fn vault_wasm(env: Env) -> BytesN<32> {
        env.storage().instance().get(&DataKey::VaultWasm).unwrap()
    }
}

fn salt(env: &Env, owner: &Address) -> BytesN<32> {
    env.crypto().sha256(&owner.clone().to_xdr(env)).into()
}

#[cfg(test)]
mod test;
