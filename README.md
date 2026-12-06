# QPAD - The Quantum Launchpad

*Launching beyond the classical era.* A Solana launchpad where every token has a security profile read from the chain.

## What works now (round 1)
- **Verifier** (`/`): paste any mint on mainnet or devnet. QPAD reads the chain and grades it A to F from five weighted checks: mint authority, freeze authority, Token-2022 extensions, metadata mutability, holder concentration (wallets only; pools and curves shown apart). A critical failure caps the grade at C.
- **Quantum exposure indicator**: Solana addresses are the public key, so live keys are exposed to a future quantum attacker. QPAD reports `none` (all authorities revoked), `reduced` (multisig or program), or `exposed` (single key). It does not claim tokens are quantum-proof.
- **Plain-words explainer** (`/api/analyze`): with `ANTHROPIC_API_KEY` set, a model rewrites the checked facts in plain language (only facts, no token text, no advice); without it, a built-in summary is used.
- **Launch** (`/admin`): Raydium LaunchLab launch from your own wallet (ported from CoolPad). Launched coins are listed on the home page with a Check button.

## Round 2
pump.fun launches (with fee-split locking and the charity route), on-chain verification record, launch presets, Q-Vault research.

## Settings (Railway variables)
| Name | Purpose |
|---|---|
| `ADMIN_TOKEN` | admin password, 8+ characters (admin is off without it) |
| `CLUSTER` | `devnet` (default) or `mainnet` for launches |
| `RPC_URL` / `DEVNET_RPC_URL` | private RPC endpoints; the public ones are used for reading if unset, but launching on mainnet needs `RPC_URL` |
| `PLATFORM_ID` | your own LaunchLab platform (optional) |
| `ANTHROPIC_API_KEY`, `AI_MODEL` | optional, for the AI explainer |
| `PUBLIC_URL`, `DATA_DIR` | optional |

## Honest limits
Grades are information from public chain data, not advice, and a good grade does not mean a token is safe. The LaunchLab launcher has not been run end to end yet; the verifier is tested against a simulated chain, not yet against live mainnet accounts.

`npm test` runs the tests; `npm run build` bundles the launcher (Railway runs it automatically).
