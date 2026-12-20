//! Disposable device and isolated server verifier.
use rcgen::{KeyPair, PKCS_ECDSA_P256_SHA256, PublicKeyData};
use serde_json::json;
use std::{
    io::{Read, Write},
    time::Duration,
};
use tokio::time::timeout;
mod channel;
mod wire;
use wire::{Setup, enroll};
#[cfg(test)]
use {enrollment::make_csr, rcgen::CertificateParams, wire::HOST};
mod enrollment;

mod csr;
use csr::{MAX_CSR, sha, verified_spki};
#[cfg(feature = "issuer")]
mod certificate;
#[cfg(feature = "issuer")]
mod completion;
#[cfg(feature = "issuer")]
mod device_tls;
#[cfg(feature = "issuer")]
mod pickup;
#[cfg(feature = "issuer")]
mod rpc;
#[cfg(feature = "issuer")]
mod transport;
#[cfg(feature = "issuer")]
use transport::Backend;

// A bounded subprocess. Only verified public DER goes to the parent pipe.
fn verify() -> Option<()> {
    let mut input = Vec::new();
    std::io::stdin()
        .take(MAX_CSR as u64 + 1)
        .read_to_end(&mut input)
        .ok()?;
    std::io::stdout().write_all(verified_spki(&input)?).ok()
}

async fn device(pickup_mode: bool, _read_mode: bool) -> Option<std::process::ExitCode> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    // Private socket in a fresh 0700 directory. No command-line secrets,
    // process environment, key files or MCP stdio.
    let mut pipe = tokio::net::UnixStream::connect("device.sock").await.ok()?;
    let size = pipe.read_u16().await.ok()?;
    if size > 8192 {
        return None;
    }
    let mut data = vec![0; size as usize];
    pipe.read_exact(&mut data).await.ok()?;
    let setup: Setup = serde_json::from_slice(&data).ok()?;
    #[cfg(feature = "issuer")]
    if pickup_mode {
        certificate::check_root(setup.issuer.as_deref()?)?;
    }
    let key = KeyPair::generate_for(&PKCS_ECDSA_P256_SHA256).ok()?;
    let (r, digest) = enroll(&setup, &key).await?;
    #[cfg(feature = "issuer")]
    if r.ticket.is_some() != pickup_mode
        || setup.issuer.is_some() != pickup_mode
        || (!pickup_mode && setup.completion.is_some())
        || setup.reads.is_some() != _read_mode
        || (_read_mode && setup.completion.is_none())
    {
        return None;
    }
    let result =
        json!({"id":r.id,"code":r.code,"peer":sha(&key.subject_public_key_info()),"digest":digest});
    pipe.write_all(&serde_json::to_vec(&result).ok()?)
        .await
        .ok()?;
    pipe.shutdown().await.ok()?;
    // The UI may signal readiness, never choose the bytes to sign.
    if pipe.read_u8().await.ok()? != 0 {
        return None;
    }
    if pickup_mode {
        #[cfg(feature = "issuer")]
        {
            let (der, _) = pickup::receive(&setup, &r, &key).await?;
            if let Some(ports) = &setup.completion {
                return completion::run(&setup, ports, key, der).await;
            }
        }
        #[cfg(not(feature = "issuer"))]
        return None;
    }
    drop(key);
    Some(std::process::ExitCode::SUCCESS)
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> std::process::ExitCode {
    std::panic::set_hook(Box::new(|_| {}));
    let outcome = match std::env::args().nth(1).as_deref() {
        #[cfg(feature = "issuer")]
        Some("check") => certificate::inspect().map(|_| std::process::ExitCode::SUCCESS),
        Some("verify") => verify().map(|_| std::process::ExitCode::SUCCESS),
        #[cfg(feature = "issuer")]
        Some("first-read") => timeout(Duration::from_secs(60), device(true, true))
            .await
            .ok()
            .flatten(),
        #[cfg(feature = "issuer")]
        Some("pickup") => timeout(Duration::from_secs(18), device(true, false))
            .await
            .ok()
            .flatten(),
        Some("device") => timeout(Duration::from_secs(8), device(false, false))
            .await
            .ok()
            .flatten(),
        _ => None,
    };
    outcome.unwrap_or(std::process::ExitCode::FAILURE)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn one_profile_only() {
        let key = KeyPair::generate_for(&PKCS_ECDSA_P256_SHA256).unwrap();
        let mut der = make_csr(&key).unwrap();
        assert!(verified_spki(&der).unwrap() == key.subject_public_key_info());
        for i in 0..der.len() {
            let mut invalid = der.clone();
            invalid[i] ^= 1;
            assert!(verified_spki(&invalid).is_none());
        }
        der.push(0);
        assert!(verified_spki(&der).is_none());
        let with_san = CertificateParams::new(vec![HOST.to_string()])
            .unwrap()
            .serialize_request(&key)
            .unwrap();
        assert!(verified_spki(with_san.der()).is_none());
        let other = KeyPair::generate_for(&rcgen::PKCS_ECDSA_P384_SHA384).unwrap();
        assert!(verified_spki(&make_csr(&other).unwrap()).is_none());
    }
}
