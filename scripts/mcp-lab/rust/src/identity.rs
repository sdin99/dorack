//! Only the separate synthetic transport runner accepts a provisioned identity.
use super::Backend;
use serde::Deserialize;
use std::{io::Read, os::unix::net::UnixStream, sync::Arc, time::Duration};
use tokio_rustls::{
    TlsConnector,
    rustls::{
        self, ClientConfig, RootCertStore,
        client::Resumption,
        pki_types::{CertificateDer, PrivateKeyDer, pem::PemObject},
    },
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Identity {
    port: u16,
    ca: String,
    cert: String,
    key: String,
}

impl Backend {
    pub fn load() -> Option<Self> {
        // The lab starts us in a private tmpfs directory containing
        // only a one-shot Unix socket. MCP stdin carries JSON-RPC only.
        let pipe = UnixStream::connect("identity.sock").ok()?;
        pipe.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
        let mut data = Vec::new();
        pipe.take(16385).read_to_end(&mut data).ok()?;
        if data.len() > 16384 {
            return None;
        }
        let id: Identity = serde_json::from_slice(&data).ok()?;
        if id.port == 0 {
            return None;
        }
        let mut roots = RootCertStore::empty();
        roots
            .add(CertificateDer::from_pem_slice(id.ca.as_bytes()).ok()?)
            .ok()?;
        let cert = CertificateDer::from_pem_slice(id.cert.as_bytes()).ok()?;
        let key = PrivateKeyDer::from_pem_slice(id.key.as_bytes()).ok()?;
        let mut cfg =
            ClientConfig::builder_with_provider(rustls::crypto::ring::default_provider().into())
                .with_protocol_versions(&[&rustls::version::TLS13])
                .ok()?
                .with_root_certificates(roots)
                .with_client_auth_cert(vec![cert], key)
                .ok()?;
        cfg.resumption = Resumption::disabled();
        Self::connected(&[id.port], TlsConnector::from(Arc::new(cfg)))
    }
}
