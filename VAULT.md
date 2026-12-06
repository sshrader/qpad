# QPAD Vault (beta design) - status: NOT BUILT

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
A signing tool that derives one-time keys from a single master seed and index (so users back up a seed, not a key per withdrawal) and signs digests. Needs the crate's `sign` feature; it is a command-line tool, not browser code.

## Known risks
Unaudited library; one-time keys can be lost if the index is not tracked; the program's own upgrade authority must be revoked or placed behind a multisig; Ed25519 still signs the transaction envelope, and the vault protects the funds, not the transaction.

## What is built so far
The verifier recognizes a QPAD vault: set `QPAD_VAULT_PROGRAM` to the program address and any mint or metadata authority held by a vault account is reported as a post-quantum vault (quantum exposure `pq`). Tested against a simulated chain only.
