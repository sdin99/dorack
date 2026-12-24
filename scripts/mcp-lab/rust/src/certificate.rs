//! Strict, lab-only device certificate profile. All times are UTC seconds.
use crate::csr::sha;
use rcgen::{
    BasicConstraints, CertificateParams, DistinguishedName, DnType, ExtendedKeyUsagePurpose, IsCa,
    Issuer, KeyUsagePurpose, PKCS_ECDSA_P256_SHA256, PublicKeyData, SerialNumber,
    SignatureAlgorithm, SigningKey, SubjectPublicKeyInfo,
};
use time::OffsetDateTime;
use x509_parser::prelude::{FromDer, X509Certificate};

pub fn hex(input: &[u8]) -> String {
    input.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn now() -> i64 {
    OffsetDateTime::now_utc().unix_timestamp()
}

fn base(start: i64, end: i64, serial: &[u8], name: &str) -> Option<CertificateParams> {
    if start >= end {
        return None;
    }
    let mut p = CertificateParams::default();
    p.not_before = OffsetDateTime::from_unix_timestamp(start).ok()?;
    p.not_after = OffsetDateTime::from_unix_timestamp(end).ok()?;
    p.serial_number = Some(SerialNumber::from_slice(serial));
    p.distinguished_name = DistinguishedName::new();
    p.distinguished_name.push(DnType::CommonName, name);
    Some(p)
}
pub fn root(start: i64, end: i64) -> Option<CertificateParams> {
    let mut p = base(start, end, &[1], "Dorack disposable device CA")?;
    p.is_ca = IsCa::Ca(BasicConstraints::Constrained(0));
    p.key_usages = vec![KeyUsagePurpose::KeyCertSign];
    Some(p)
}
pub fn leaf(start: i64, end: i64, serial: &str) -> Option<CertificateParams> {
    if serial.len() != 34
        || !serial.starts_with("01")
        || !serial.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return None;
    }
    let raw = (0..34)
        .step_by(2)
        .map(|i| u8::from_str_radix(&serial[i..i + 2], 16))
        .collect::<Result<Vec<_>, _>>()
        .ok()?;
    let mut p = base(start, end, &raw, &format!("device-{serial}"))?;
    p.is_ca = IsCa::ExplicitNoCa;
    p.key_usages = vec![KeyUsagePurpose::DigitalSignature];
    p.extended_key_usages = vec![ExtendedKeyUsagePurpose::ClientAuth];
    p.use_authority_key_identifier_extension = true;
    Some(p)
}

// Re-encode only after independent signature verification. This adapter has
// no private key. It can reproduce the verified signature for the exact same
// signed bytes only. Full equality checks names, critical bits, identifiers,
// serial, algorithm parameters, extension order, lengths and trailing data.
struct VerifiedSignature<'a> {
    point: &'a [u8],
    signed: &'a [u8],
    signature: &'a [u8],
}
impl PublicKeyData for VerifiedSignature<'_> {
    fn der_bytes(&self) -> &[u8] {
        self.point
    }
    fn algorithm(&self) -> &'static SignatureAlgorithm {
        &PKCS_ECDSA_P256_SHA256
    }
}
impl SigningKey for VerifiedSignature<'_> {
    fn sign(&self, msg: &[u8]) -> Result<Vec<u8>, rcgen::Error> {
        if self.signed != msg {
            return Err(rcgen::Error::InvalidCertificationRequestSignature);
        }
        Ok(self.signature.to_vec())
    }
}
fn parse(input: &[u8]) -> Option<X509Certificate<'_>> {
    if !(128..=2048).contains(&input.len()) {
        return None;
    }
    let (rest, x) = X509Certificate::from_der(input).ok()?;
    if !rest.is_empty()
        || !x.validity().is_valid()
        || x.validity().not_after.timestamp() <= now()
        || x.public_key().subject_public_key.data.len() != 65
    {
        return None;
    }
    x.extensions_map().ok()?;
    Some(x)
}
pub fn check_root(der: &[u8]) -> Option<X509Certificate<'_>> {
    let ca = parse(der)?;
    ca.verify_signature(None).ok()?;
    let bc = ca.basic_constraints().ok()??;
    if !bc.value.ca
        || bc.value.path_len_constraint != Some(0)
        || ca.key_usage().ok()??.value.flags != 32
        || ca.extended_key_usage().ok()?.is_some()
    {
        return None;
    }
    let p = root(
        ca.validity().not_before.timestamp(),
        ca.validity().not_after.timestamp(),
    )?;
    let key = VerifiedSignature {
        point: &ca.public_key().subject_public_key.data,
        signed: ca.tbs_certificate.as_ref(),
        signature: &ca.signature_value.data,
    };
    if p.self_signed(&key).ok()?.der().as_ref() != der {
        return None;
    }
    Some(ca)
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Expected {
    pub peer: String,
    pub serial: String,
    pub start: i64,
    pub end: i64,
}
pub fn check_leaf(ca_der: &[u8], der: &[u8], expected: &Expected) -> Option<()> {
    let ca = check_root(ca_der)?;
    let x = parse(der)?;
    x.verify_signature(Some(ca.public_key())).ok()?;
    if expected.start < ca.validity().not_before.timestamp()
        || expected.end > ca.validity().not_after.timestamp()
        || expected.start != x.validity().not_before.timestamp()
        || expected.end != x.validity().not_after.timestamp()
        || hex(&sha(x.public_key().raw)) != expected.peer
        || x.basic_constraints().ok()??.value.ca
        || x.key_usage().ok()??.value.flags != 1
        || !x.extended_key_usage().ok()??.value.client_auth
    {
        return None;
    }
    let key = VerifiedSignature {
        point: &ca.public_key().subject_public_key.data,
        signed: x.tbs_certificate.as_ref(),
        signature: &x.signature_value.data,
    };
    let issuer = Issuer::new(
        root(
            ca.validity().not_before.timestamp(),
            ca.validity().not_after.timestamp(),
        )?,
        key,
    );
    let public = SubjectPublicKeyInfo::from_der(x.public_key().raw).ok()?;
    let canonical = leaf(expected.start, expected.end, &expected.serial)?
        .signed_by(&public, &issuer)
        .ok()?;
    (canonical.der().as_ref() == der).then_some(())
}

#[allow(dead_code)]
pub fn inspect() -> Option<()> {
    use std::io::Read;
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Input {
        ca: Vec<u8>,
        der: Option<Vec<u8>>,
        expected: Option<Expected>,
    }
    let mut bytes = Vec::new();
    std::io::stdin().take(18001).read_to_end(&mut bytes).ok()?;
    if bytes.len() > 18000 {
        return None;
    }
    let input: Input = serde_json::from_slice(&bytes).ok()?;
    match (input.der, input.expected) {
        (None, None) => check_root(&input.ca).map(|_| ()),
        (Some(cert), Some(e)) => check_leaf(&input.ca, &cert, &e),
        _ => None,
    }
}
