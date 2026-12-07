//! QPAD vault signing tool (host only). UNTESTED, UNAUDITED. See ../../VAULT.md.
//!
//! Each one-time key lives in its own key file managed by `solana-winternitz`
//! (exclusive lock; signing spends the key even if the transaction later fails).
//! Back up the whole key directory; NEVER restore an older copy of a key file.
//!
//!   qpad-vault new-key <file>                     create a key file, print its verifying key (hex)
//!   qpad-vault pubkey <file>                      print the verifying key of an existing key file
//!   qpad-vault address <program> <vault_id_hex>   print vault PDA and bump
//!   qpad-vault sign <key-file> <program> <vault> <nonce> <amount> <dest> <next_key_hex> <next_max>
//!                                                 print the signature (hex); amounts in lamports
//!
//! Withdraw flow: new-key for the NEXT key, then sign with the CURRENT key, passing the next key's hex.
use qpad_vault::{KEY_LEN, digest};
use solana_winternitz::SigningKey;
use std::process::exit;

fn die(msg: &str) -> ! {
    eprintln!("error: {msg}");
    exit(1)
}

fn addr(s: &str) -> [u8; 32] {
    bs58::decode(s).into_vec().ok().and_then(|v| v.try_into().ok()).unwrap_or_else(|| die("bad base58 address"))
}

fn num(s: &str) -> u64 {
    s.parse().unwrap_or_else(|_| die("bad number"))
}

fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    match a.first().map(String::as_str) {
        Some("new-key") if a.len() == 2 => {
            let k = SigningKey::create(&a[1]).unwrap_or_else(|e| die(&format!("{e:?}")));
            println!("{}", hex::encode(k.verifying_key().as_bytes()));
        }
        Some("pubkey") if a.len() == 2 => {
            let k = SigningKey::open(&a[1]).unwrap_or_else(|e| die(&format!("{e:?}")));
            println!("{}", hex::encode(k.verifying_key().as_bytes()));
        }
        Some("address") if a.len() == 3 => {
            let program = addr(&a[1]);
            let id = hex::decode(&a[2]).ok().filter(|v| v.len() == 32).unwrap_or_else(|| die("vault_id must be 32 bytes hex"));
            let (pda, bump) = solana_address::Address::find_program_address(&[b"vault", &id], &program.into());
            println!("{pda} bump={bump}");
        }
        Some("sign") if a.len() == 9 => {
            let (program, vault, dest) = (addr(&a[2]), addr(&a[3]), addr(&a[6]));
            let (nonce, amount, next_max) = (num(&a[4]), num(&a[5]), num(&a[8]));
            let next_key: [u8; KEY_LEN] =
                hex::decode(&a[7]).ok().and_then(|v| v.try_into().ok()).unwrap_or_else(|| die("next_key must be 41 bytes hex"));
            let msg = digest(&program, &vault, nonce, amount, &dest, &next_key, next_max);
            let k = SigningKey::open(&a[1]).unwrap_or_else(|e| die(&format!("{e:?}")));
            let sig = k.sign(&msg).unwrap_or_else(|e| die(&format!("{e:?}")));
            // Self-check before printing; the key is already spent either way.
            k.verifying_key().verify(&msg, &sig).unwrap_or_else(|_| die("signature failed self-check"));
            println!("{}", hex::encode(sig.as_bytes()));
        }
        _ => die("usage: new-key <file> | pubkey <file> | address <program> <vault_id_hex> | sign <key-file> <program> <vault> <nonce> <amount> <dest> <next_key_hex> <next_max>"),
    }
}
