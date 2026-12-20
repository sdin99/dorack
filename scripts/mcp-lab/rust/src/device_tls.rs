//! One registration key for all handshakes, with no private key serialization.
use std::{fmt, sync::Arc};
use tokio_rustls::rustls::{
    self, SignatureAlgorithm, SignatureScheme,
    sign::{Signer, SigningKey},
};

pub(crate) struct Device(pub(crate) Arc<dyn rcgen::SigningKey + Send + Sync>);
impl fmt::Debug for Device {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Device")
    }
}
const SCHEME: SignatureScheme = SignatureScheme::ECDSA_NISTP256_SHA256;
impl SigningKey for Device {
    fn choose_scheme(&self, offered: &[SignatureScheme]) -> Option<Box<dyn Signer>> {
        if !offered.contains(&SCHEME) {
            return None;
        }
        Some(Box::new(Device(self.0.clone())))
    }
    fn algorithm(&self) -> SignatureAlgorithm {
        SignatureAlgorithm::ECDSA
    }
}
impl Signer for Device {
    fn sign(&self, message: &[u8]) -> Result<Vec<u8>, rustls::Error> {
        self.0
            .sign(message)
            .map_err(|_| rustls::Error::General("device unavailable".into()))
    }
    fn scheme(&self) -> SignatureScheme {
        SCHEME
    }
}
