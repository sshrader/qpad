# QPAD Vault (beta design) - status: DRAFT WRITTEN, NEVER COMPILED OR RUN

A SOL treasury held by a program-owned account (PDA). Funds leave only with a valid post-quantum (hash-based, one-time) signature, so an Ed25519 key alone cannot move them.

## Scheme
- Signatures: Winternitz one-time signatures, using the maintained `solana-winternitz` crate **0.3.0 or later** (DKKW25, 849-byte signature, 41-byte verifying key, verification uses the `sol_keccak256` syscall). Never 0.1.x (missing checksum, forgeable). The crate and `winterwallet` describe themselves as **unaudited**.
- A key signs once. Every withdrawal therefore registers the *next* verifying key in the same instruction (rolling keys). A published signature is never reused.
- No new cryptography is written for QPAD.

## Accounts
Vault PDA, seeds `["vault", vault_id(32)]`, owned by the QPAD vault program. Data: version, nonce (u64), current verifying key (41 bytes), max lamports per withdrawal (u64).

## Instructions
0. `init(vault_id, verifying_key, max_per_withdrawal)`: creates the PDA (rent-exempt). Anyone can pay.
1. `withdraw(amount, destination, next_key, next_max, signature)`: digest = keccak256("QPAD-VAULT-v1" || program_id || vault || nonce || amount || destination || next_key || next_max). Checks the signature against the stored key, `amount <= max`, and that the vault stays rent-exempt. Then moves lamports, stores `next_key` and `next_max`, increments nonce. Any relayer can submit it; the signed digest binds the destination.
Deposits are plain SOL transfers to the PDA.
Planned next: time-lock with cancel, SPL token support, mint/freeze authority hand-off, recovery key.

## Client
A command-line signing tool (`vault/client`), not browser code. It uses the crate's own file-based `SigningKey` (needs the `sign` feature): each one-time key is its own key file, so users back up the key directory, not a seed. The crate has no seed-and-index derivation; its `hazmat` module only imports raw secrets and leaves one-use tracking to the caller, so deriving from a seed would mean writing new key-management code, which this design avoids. Never restore an older copy of a key file.

## Known risks
Unaudited library; one-time keys can be lost if the index is not tracked; the program's own upgrade authority must be revoked or placed behind a multisig; Ed25519 still signs the transaction envelope, and the vault protects the funds, not the transaction.

## What is built so far
Program and client drafts are in `vault/` (Pinocchio 0.12, `solana-winternitz` =0.3.0). They have never been compiled, tested, or deployed; the Pinocchio and client calls were written from partial docs. To check: `cd vault && cargo test`, then `cargo build-sbf --features bpf-entrypoint` in `program/`. Needs a test on a local validator (init, withdraw, wrong signature, replay, rent floor, prefunded PDA) before any funds.

The verifier recognizes a QPAD vault: set `QPAD_VAULT_PROGRAM` to the program address and any mint or metadata authority held by a vault account is reported as a post-quantum vault (quantum exposure `pq`). Tested against a simulated chain only.
