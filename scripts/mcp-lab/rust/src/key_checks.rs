//! Disposable certificates and a mutually authenticated handshake over memory.
//! No user-provided payload reaches the signing code.
use crate::{
    Result,
    certificate::{self, Expected, hex, now},
    cng::Key,
    csr::{sha, verified_spki},
    device_tls::Device,
    enrollment::{Pickup, make_csr, transcript},
    fresh,
};
use rcgen::{
    CertificateParams, ExtendedKeyUsagePurpose, Issuer, KeyPair, PKCS_ECDSA_P256_SHA256,
    PublicKeyData, SigningKey,
};
use ring::signature::{ECDSA_P256_SHA256_ASN1, UnparsedPublicKey};
use std::sync::Arc;
use tokio_rustls::rustls::{
    self, ClientConfig, ClientConnection, ProtocolVersion, RootCertStore, ServerConfig,
    ServerConnection,
    pki_types::{CertificateDer, PrivatePkcs8KeyDer, ServerName},
    server::WebPkiClientVerifier,
    sign::{CertifiedKey, SingleCertAndKey},
};

pub(crate) struct Platform {
    handle: Key,
    point: [u8; 65],
}
impl Platform {
    #[cfg(feature = "windows-recovery")]
    pub(crate) fn verified(handle: Key) -> Result<Self> {
        handle.policy()?;
        let point = handle.public()?;
        Ok(Self { handle, point })
    }
}
impl PublicKeyData for Platform {
    fn der_bytes(&self) -> &[u8] {
        &self.point
    }
    fn algorithm(&self) -> &'static rcgen::SignatureAlgorithm {
        &PKCS_ECDSA_P256_SHA256
    }
}
impl SigningKey for Platform {
    fn sign(&self, message: &[u8]) -> std::result::Result<Vec<u8>, rcgen::Error> {
        self.handle
            .sign(message)
            .map_err(|_| rcgen::Error::RemoteKeyError)
    }
}

pub fn exercise(handle: Key, point: [u8; 65]) -> Result<()> {
    verify_flow(Platform { handle, point })
}

fn proof(key: &impl SigningKey, message: &[u8]) -> Result<()> {
    let sig = key.sign(message).map_err(|_| "proof signing")?;
    let public = UnparsedPublicKey::new(&ECDSA_P256_SHA256_ASN1, key.der_bytes());
    public
        .verify(message, &sig)
        .map_err(|_| "proof verification")?;
    if public.verify(&sha(message), &sig).is_ok() {
        return Err("wrong proof input accepted");
    }
    Ok(())
}

fn verify_flow(key: impl SigningKey + Send + Sync + 'static) -> Result<()> {
    let csr = make_csr(&key).ok_or("CSR signing")?;
    if verified_spki(&csr) != Some(key.subject_public_key_info().as_slice()) {
        return Err("CSR verification");
    }
    let install = uuid::Uuid::from_bytes(fresh()?[..16].try_into().unwrap()).to_string();
    let id = uuid::Uuid::from_bytes(fresh()?[..16].try_into().unwrap()).to_string();
    proof(
        &key,
        &transcript(&install, &id, &csr, &fresh()?).ok_or("registration")?,
    )?;

    let t = now();
    let ca_key = KeyPair::generate_for(&PKCS_ECDSA_P256_SHA256).map_err(|_| "fixture CA key")?;
    let params = certificate::root(t - 60, t + 3600).ok_or("fixture CA")?;
    let root = params.self_signed(&ca_key).map_err(|_| "fixture CA")?;
    let ca = Issuer::from_params(&params, &ca_key);
    let peer = sha(&key.subject_public_key_info());
    let expected = Expected {
        peer: hex(&peer),
        serial: format!("01{}", hex(&fresh()?[..16])),
        start: t - 5,
        end: t + 600,
    };
    let leaf = certificate::leaf(expected.start, expected.end, &expected.serial)
        .ok_or("leaf")?
        .signed_by(&key, &ca)
        .map_err(|_| "issue fixture")?;
    certificate::check_leaf(root.der(), leaf.der(), &expected)
        .ok_or("device certificate verification")?;
    let pickup = Pickup {
        installation: install.clone(),
        id: id.clone(),
        peer,
        issuer: sha(root.der()),
        leaf: sha(leaf.der()),
        nonce: fresh()?,
        deadline: (t + 45) * 1000,
        start: expected.start,
        end: expected.end,
        serial: expected.serial,
    };
    let msg = pickup
        .transcript(&install, &id, root.der(), &key)
        .ok_or("pickup")?;
    proof(&key, &msg)?;
    if pickup.transcript(&install, &id, &[], &key).is_some() {
        return Err("different issuer accepted");
    }

    mutual_tls(
        key,
        leaf.der().clone(),
        root.der().clone(),
        root.der().clone(),
        &ca,
    )
}

pub(crate) fn mutual_tls(
    key: impl SigningKey + Send + Sync + 'static,
    leaf: CertificateDer<'static>,
    device_root: CertificateDer<'static>,
    server_root: CertificateDer<'static>,
    ca: &Issuer<'_, impl SigningKey>,
) -> Result<()> {
    let mut server =
        CertificateParams::new(vec!["mcp.example.com".into()]).map_err(|_| "server name")?;
    server.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth];
    let server_key =
        KeyPair::generate_for(&PKCS_ECDSA_P256_SHA256).map_err(|_| "fixture TLS key")?;
    let server_cert = server
        .signed_by(&server_key, ca)
        .map_err(|_| "server certificate")?;
    let client = CertifiedKey::new(vec![leaf], Arc::new(Device(Arc::new(key))));
    handshake(
        device_root,
        server_root,
        client,
        server_cert.der().clone(),
        server_key,
    )
    .ok_or("mutual TLS 1.3")
}

fn handshake(
    root: CertificateDer<'static>,
    server_root: CertificateDer<'static>,
    identity: CertifiedKey,
    server_cert: CertificateDer<'static>,
    server_key: KeyPair,
) -> Option<()> {
    let mut roots = RootCertStore::empty();
    roots.add(root).ok()?;
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let verifier = WebPkiClientVerifier::builder_with_provider(Arc::new(roots), provider.clone())
        .build()
        .ok()?;
    let versions = &[&rustls::version::TLS13];
    let expected = identity.cert.first()?.clone();
    let mut server_roots = RootCertStore::empty();
    server_roots.add(server_root).ok()?;
    let mut client = ClientConfig::builder_with_provider(provider.clone())
        .with_protocol_versions(versions)
        .ok()?
        .with_root_certificates(server_roots)
        .with_client_cert_resolver(Arc::new(SingleCertAndKey::from(identity)));
    client.resumption = rustls::client::Resumption::disabled();
    let server = ServerConfig::builder_with_provider(provider)
        .with_protocol_versions(versions)
        .ok()?
        .with_client_cert_verifier(verifier)
        .with_single_cert(
            vec![server_cert.clone()],
            PrivatePkcs8KeyDer::from(server_key.serialize_der()).into(),
        )
        .ok()?;
    let mut a = ClientConnection::new(
        Arc::new(client),
        ServerName::try_from("mcp.example.com").ok()?,
    )
    .ok()?;
    let mut b = ServerConnection::new(Arc::new(server)).ok()?;
    for _ in 0..12 {
        let mut buf = Vec::new();
        if a.wants_write() {
            a.write_tls(&mut buf).ok()?;
            b.read_tls(&mut buf.as_slice()).ok()?;
            b.process_new_packets().ok()?;
            buf.clear();
        }
        if b.wants_write() {
            b.write_tls(&mut buf).ok()?;
            a.read_tls(&mut buf.as_slice()).ok()?;
            a.process_new_packets().ok()?;
        }
        if !a.is_handshaking() && !b.is_handshaking() {
            return (a.protocol_version() == Some(ProtocolVersion::TLSv1_3)
                && b.protocol_version() == a.protocol_version()
                && a.peer_certificates()? == [server_cert]
                && b.peer_certificates()? == [expected])
            .then_some(());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn in_memory_control_without_platform_key() {
        verify_flow(KeyPair::generate_for(&PKCS_ECDSA_P256_SHA256).unwrap()).unwrap();
    }
    #[test]
    fn wrong_proof_key_is_rejected() {
        let a = KeyPair::generate_for(&PKCS_ECDSA_P256_SHA256).unwrap();
        let b = KeyPair::generate_for(&PKCS_ECDSA_P256_SHA256).unwrap();
        let msg = fresh().unwrap();
        let sig = a.sign(&msg).unwrap();
        let public = UnparsedPublicKey::new(&ECDSA_P256_SHA256_ASN1, b.der_bytes());
        assert!(public.verify(&msg, &sig).is_err());
    }
}
