//! Canonical signed messages shared by the disposable device and the Windows lab.
use crate::csr::sha;
use rcgen::{CertificateParams, DistinguishedName, SigningKey};
use uuid::Uuid;

pub(crate) fn make_csr(key: &impl SigningKey) -> Option<Vec<u8>> {
    let mut params = CertificateParams::default();
    params.distinguished_name = DistinguishedName::new();
    Some(params.serialize_request(key).ok()?.der().to_vec())
}

pub(crate) fn transcript(install: &str, id: &str, csr: &[u8], nonce: &[u8; 32]) -> Option<Vec<u8>> {
    let mut data = b"dorack/enroll/v1".to_vec();
    for field in [install, id] {
        let uuid = Uuid::parse_str(field).ok()?;
        if uuid.to_string() != field {
            return None;
        }
        data.extend_from_slice(uuid.as_bytes());
    }
    data.extend_from_slice(&sha(csr));
    data.extend_from_slice(nonce);
    Some(data)
}

#[cfg(any(feature = "issuer", all(feature = "windows-key", windows)))]
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Pickup {
    pub(crate) installation: String,
    pub(crate) id: String,
    pub(crate) peer: [u8; 32],
    pub(crate) issuer: [u8; 32],
    pub(crate) leaf: [u8; 32],
    pub(crate) nonce: [u8; 32],
    pub(crate) deadline: i64,
    pub(crate) start: i64,
    pub(crate) end: i64,
    pub(crate) serial: String,
}

#[cfg(any(feature = "issuer", all(feature = "windows-key", windows)))]
impl Pickup {
    pub(crate) fn transcript(
        &self,
        installation: &str,
        id: &str,
        issuer: &[u8],
        key: &impl SigningKey,
    ) -> Option<Vec<u8>> {
        let seconds = time::OffsetDateTime::now_utc().unix_timestamp();
        if self.id != id
            || self.installation != installation
            || self.peer != sha(&key.subject_public_key_info())
            || self.issuer != sha(issuer)
            || self.start > seconds
            || self.end <= seconds
            || self.deadline <= seconds * 1000
            || self.deadline > (seconds + 61) * 1000
            || self.deadline > self.end.checked_mul(1000)?
            || self.serial.len() != 34
            || !self.serial.starts_with("01")
            || !self
                .serial
                .bytes()
                .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
        {
            return None;
        }
        let mut data = b"dorack/pickup/v1".to_vec();
        for field in [&self.installation, &self.id] {
            let uuid = Uuid::parse_str(field).ok()?;
            if uuid.to_string() != *field {
                return None;
            }
            data.extend_from_slice(uuid.as_bytes());
        }
        for hash in [self.peer, self.issuer, self.leaf, self.nonce] {
            data.extend_from_slice(&hash);
        }
        for n in [self.deadline, self.start, self.end] {
            data.extend_from_slice(&n.to_be_bytes());
        }
        data.extend_from_slice(self.serial.as_bytes());
        Some(data)
    }
}
