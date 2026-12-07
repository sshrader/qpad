//! QPAD vault program (Pinocchio). See ../../VAULT.md.
//!
//! STATUS: UNTESTED. This has never been compiled or run. The Pinocchio 0.12 calls
//! (AccountView accessors, Rent, CPI types) were written from partial documentation;
//! expect small compile fixes. The `solana-winternitz` crate is unaudited.
//!
//! No cryptography is implemented here: signatures are checked by `solana-winternitz`
//! (DKKW25, keccak256 via the `sol_keccak256` syscall) and the digest is keccak256.
#![cfg_attr(target_os = "solana", no_std)]

use pinocchio::{
    AccountView, Address, ProgramResult,
    cpi::{Seed, Signer},
    error::ProgramError,
    sysvars::{Sysvar, rent::Rent},
};
use pinocchio_system::instructions::{Allocate, Assign, CreateAccount, Transfer};
use solana_winternitz::{Signature, VerifyingKey};

#[cfg(feature = "bpf-entrypoint")]
pinocchio::entrypoint!(process_instruction);

/// Domain separator hashed into every withdrawal digest.
pub const DOMAIN: &[u8] = b"QPAD-VAULT-v1";
pub const KEY_LEN: usize = 41;
pub const SIG_LEN: usize = 849;
pub const VERSION: u8 = 1;

// Vault account layout (little-endian integers, no padding).
pub const OFF_VERSION: usize = 0;
pub const OFF_BUMP: usize = 1;
pub const OFF_ID: usize = 2;
pub const OFF_NONCE: usize = 34;
pub const OFF_KEY: usize = 42;
pub const OFF_MAX: usize = 83;
pub const VAULT_SIZE: usize = 91;

pub const IX_INIT: u8 = 0;
pub const IX_WITHDRAW: u8 = 1;

/// Custom errors (ProgramError::Custom).
#[repr(u32)]
pub enum VaultError {
    BadInstruction = 1,
    BadAccount = 2,
    AlreadyInitialized = 3,
    ExceedsMax = 4,
    BelowRentExempt = 5,
    BadSignature = 6,
    NonceOverflow = 7,
    ZeroAmount = 8,
}
impl From<VaultError> for ProgramError {
    fn from(e: VaultError) -> Self {
        ProgramError::Custom(e as u32)
    }
}

/// keccak256("QPAD-VAULT-v1" || program_id || vault || nonce || amount || destination || next_key || next_max)
/// Integers are u64 little-endian. Shared with the client so both sides agree.
pub fn digest(
    program_id: &[u8; 32],
    vault: &[u8; 32],
    nonce: u64,
    amount: u64,
    destination: &[u8; 32],
    next_key: &[u8; KEY_LEN],
    next_max: u64,
) -> [u8; 32] {
    solana_keccak_hasher::hashv(&[
        DOMAIN,
        program_id,
        vault,
        &nonce.to_le_bytes(),
        &amount.to_le_bytes(),
        destination,
        next_key,
        &next_max.to_le_bytes(),
    ])
    .to_bytes()
}

fn u64_at(d: &[u8], off: usize) -> u64 {
    let mut b = [0u8; 8];
    b.copy_from_slice(&d[off..off + 8]);
    u64::from_le_bytes(b)
}

pub fn process_instruction(
    program_id: &Address,
    accounts: &mut [AccountView],
    data: &[u8],
) -> ProgramResult {
    match data.split_first() {
        Some((&IX_INIT, rest)) => init(program_id, accounts, rest),
        Some((&IX_WITHDRAW, rest)) => withdraw(program_id, accounts, rest),
        _ => Err(VaultError::BadInstruction.into()),
    }
}

/// accounts: [payer (signer, writable), vault PDA (writable), system program]
/// data: vault_id(32) | verifying_key(41) | max_per_withdrawal(u64) | bump(u8)
fn init(program_id: &Address, accounts: &[AccountView], data: &[u8]) -> ProgramResult {
    let [payer, vault, _system, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if data.len() != 32 + KEY_LEN + 8 + 1 {
        return Err(VaultError::BadInstruction.into());
    }
    if !payer.is_signer() || !payer.is_writable() || !vault.is_writable() {
        return Err(VaultError::BadAccount.into());
    }
    let vault_id = &data[..32];
    let key = &data[32..32 + KEY_LEN];
    let max = &data[32 + KEY_LEN..32 + KEY_LEN + 8];
    let bump = [data[32 + KEY_LEN + 8]];

    // Reject a malformed verifying key now, so a bad key can never lock the funds.
    VerifyingKey::ref_from_bytes(key).map_err(|_| VaultError::BadInstruction)?;

    // The PDA signature below only succeeds if `vault` is exactly
    // find_program_address(["vault", vault_id], program_id) with this bump.
    let seeds = [Seed::from(b"vault".as_slice()), Seed::from(vault_id), Seed::from(&bump)];
    let signer = [Signer::from(&seeds)];

    let needed = Rent::get()?.try_minimum_balance(VAULT_SIZE)?;
    if vault.lamports() == 0 {
        CreateAccount { from: payer, to: vault, lamports: needed, space: VAULT_SIZE as u64, owner: program_id }
            .invoke_signed(&signer)?;
    } else {
        // Someone sent SOL to the PDA before init (a deposit, or griefing). Top up, then allocate and assign.
        if vault.data_len() != 0 || !vault.owned_by(&Address::default()) {
            return Err(VaultError::AlreadyInitialized.into());
        }
        let short = needed.saturating_sub(vault.lamports());
        if short > 0 {
            Transfer { from: payer, to: vault, lamports: short }.invoke()?;
        }
        Allocate { account: vault, space: VAULT_SIZE as u64 }.invoke_signed(&signer)?;
        Assign { account: vault, owner: program_id }.invoke_signed(&signer)?;
    }

    let mut d = vault.try_borrow_mut()?;
    if d.len() != VAULT_SIZE || d[OFF_VERSION] != 0 {
        return Err(VaultError::AlreadyInitialized.into());
    }
    d[OFF_VERSION] = VERSION;
    d[OFF_BUMP] = bump[0];
    d[OFF_ID..OFF_ID + 32].copy_from_slice(vault_id);
    d[OFF_NONCE..OFF_NONCE + 8].copy_from_slice(&0u64.to_le_bytes());
    d[OFF_KEY..OFF_KEY + KEY_LEN].copy_from_slice(key);
    d[OFF_MAX..OFF_MAX + 8].copy_from_slice(max);
    Ok(())
}

/// accounts: [vault PDA (writable), destination (writable)]
/// data: amount(u64) | next_key(41) | next_max(u64) | signature(849)
/// Anyone may submit this; the signature binds the destination, so a relayer cannot redirect funds.
fn withdraw(program_id: &Address, accounts: &[AccountView], data: &[u8]) -> ProgramResult {
    let [vault, destination, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if data.len() != 8 + KEY_LEN + 8 + SIG_LEN {
        return Err(VaultError::BadInstruction.into());
    }
    if !vault.is_writable() || !destination.is_writable() || vault.address() == destination.address() {
        return Err(VaultError::BadAccount.into());
    }
    // Only accounts our own `init` created are program-owned with this layout.
    if !vault.owned_by(program_id) || vault.data_len() != VAULT_SIZE {
        return Err(VaultError::BadAccount.into());
    }

    let amount = u64_at(data, 0);
    let next_key: &[u8; KEY_LEN] = data[8..8 + KEY_LEN].try_into().unwrap();
    let next_max = u64_at(data, 8 + KEY_LEN);
    let sig_bytes = &data[8 + KEY_LEN + 8..];
    if amount == 0 {
        return Err(VaultError::ZeroAmount.into());
    }
    // The next key must be well formed, or the vault would be bricked after this withdrawal.
    VerifyingKey::ref_from_bytes(next_key).map_err(|_| VaultError::BadInstruction)?;

    let (nonce, max, cur_key) = {
        let d = vault.try_borrow()?;
        if d[OFF_VERSION] != VERSION {
            return Err(VaultError::BadAccount.into());
        }
        let mut k = [0u8; KEY_LEN];
        k.copy_from_slice(&d[OFF_KEY..OFF_KEY + KEY_LEN]);
        (u64_at(&d, OFF_NONCE), u64_at(&d, OFF_MAX), k)
    };

    if amount > max {
        return Err(VaultError::ExceedsMax.into());
    }
    let remaining = vault.lamports().checked_sub(amount).ok_or(ProgramError::InsufficientFunds)?;
    if remaining < Rent::get()?.try_minimum_balance(VAULT_SIZE)? {
        return Err(VaultError::BelowRentExempt.into());
    }
    let new_nonce = nonce.checked_add(1).ok_or(VaultError::NonceOverflow)?;
    let dest_total = destination.lamports().checked_add(amount).ok_or(ProgramError::ArithmeticOverflow)?;

    let msg = digest(
        program_id.as_ref().try_into().unwrap(),
        vault.address().as_ref().try_into().unwrap(),
        nonce,
        amount,
        destination.address().as_ref().try_into().unwrap(),
        next_key,
        next_max,
    );
    let vk = VerifyingKey::ref_from_bytes(&cur_key).map_err(|_| VaultError::BadSignature)?;
    let sig = Signature::ref_from_bytes(sig_bytes).map_err(|_| VaultError::BadSignature)?;
    vk.verify(&msg, sig).map_err(|_| VaultError::BadSignature)?;

    // Verified. Rotate the key and nonce first, then move lamports.
    {
        let mut d = vault.try_borrow_mut()?;
        d[OFF_NONCE..OFF_NONCE + 8].copy_from_slice(&new_nonce.to_le_bytes());
        d[OFF_KEY..OFF_KEY + KEY_LEN].copy_from_slice(next_key);
        d[OFF_MAX..OFF_MAX + 8].copy_from_slice(&next_max.to_le_bytes());
    }
    vault.set_lamports(remaining);
    destination.set_lamports(dest_total);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use solana_winternitz::SigningKey;

    #[test]
    fn layout_is_consistent() {
        assert_eq!(OFF_MAX + 8, VAULT_SIZE);
        assert_eq!(OFF_KEY + KEY_LEN, OFF_MAX);
        assert_eq!(OFF_NONCE + 8, OFF_KEY);
        assert_eq!(OFF_ID + 32, OFF_NONCE);
    }

    #[test]
    fn digest_binds_every_field() {
        let (p, v, d, k) = ([1u8; 32], [2u8; 32], [3u8; 32], [4u8; KEY_LEN]);
        let base = digest(&p, &v, 0, 10, &d, &k, 100);
        assert_eq!(base, digest(&p, &v, 0, 10, &d, &k, 100));
        assert_ne!(base, digest(&[9u8; 32], &v, 0, 10, &d, &k, 100));
        assert_ne!(base, digest(&p, &[9u8; 32], 0, 10, &d, &k, 100));
        assert_ne!(base, digest(&p, &v, 1, 10, &d, &k, 100));
        assert_ne!(base, digest(&p, &v, 0, 11, &d, &k, 100));
        assert_ne!(base, digest(&p, &v, 0, 10, &[9u8; 32], &k, 100));
        assert_ne!(base, digest(&p, &v, 0, 10, &d, &[9u8; KEY_LEN], 100));
        assert_ne!(base, digest(&p, &v, 0, 10, &d, &k, 101));
    }

    #[test]
    fn sign_and_verify_roundtrip_and_tamper() {
        let path = std::env::temp_dir().join(format!("qpad-test-{}.key", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let key = SigningKey::create(&path).unwrap();
        let vk_bytes = *key.verifying_key().as_bytes();
        let msg = digest(&[1; 32], &[2; 32], 0, 10, &[3; 32], &[4; KEY_LEN], 100);
        let sig = key.sign(&msg).unwrap();
        let vk = VerifyingKey::ref_from_bytes(&vk_bytes).unwrap();
        assert!(vk.verify(&msg, &sig).is_ok());
        let other = digest(&[1; 32], &[2; 32], 0, 11, &[3; 32], &[4; KEY_LEN], 100);
        assert!(vk.verify(&other, &sig).is_err());
        let _ = std::fs::remove_file(&path);
    }
}
