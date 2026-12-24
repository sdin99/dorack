//! Shared registration messages and certificate-pinned client.
use crate::{
    csr::sha,
    enrollment::{make_csr, transcript},
};
use http_body_util::{BodyExt, Full};
use hyper::{Request, body::Bytes, client::conn::http1, header};
use hyper_util::rt::TokioIo;
use rcgen::SigningKey;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio_rustls::{
    TlsConnector,
    rustls::{
        self, ClientConfig, RootCertStore,
        client::Resumption,
        pki_types::{CertificateDer, ServerName, pem::PemObject},
    },
};

pub(crate) const HOST: &str = "mcp.example.com";

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Setup {
    pub(crate) port: u16,
    pub(crate) ca: String,
    pub(crate) installation: String,
    #[cfg(any(feature = "issuer", feature = "windows-live"))]
    pub(crate) issuer: Option<Vec<u8>>,
    #[cfg(any(feature = "issuer", feature = "windows-live"))]
    pub(crate) completion: Option<Vec<u16>>,
    #[cfg(any(feature = "issuer", feature = "windows-live"))]
    pub(crate) reads: Option<Vec<u16>>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Challenge {
    installation: String,
    id: String,
    nonce: [u8; 32],
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Receipt {
    pub(crate) id: String,
    pub(crate) code: String,
    #[cfg(any(feature = "issuer", feature = "windows-live"))]
    pub(crate) ticket: Option<[u8; 32]>,
}

pub(crate) struct Client {
    port: u16,
    tls: TlsConnector,
}
impl Client {
    pub(crate) fn connector(
        setup: &Setup,
        identity: Option<rustls::sign::CertifiedKey>,
    ) -> Option<TlsConnector> {
        Self::with_root(
            CertificateDer::from_pem_slice(setup.ca.as_bytes()).ok()?,
            identity,
        )
    }
    pub(crate) fn with_root(
        root: CertificateDer<'static>,
        identity: Option<rustls::sign::CertifiedKey>,
    ) -> Option<TlsConnector> {
        let mut roots = RootCertStore::empty();
        roots.add(root).ok()?;
        let builder =
            ClientConfig::builder_with_provider(rustls::crypto::ring::default_provider().into())
                .with_protocol_versions(&[&rustls::version::TLS13])
                .ok()?
                .with_root_certificates(roots);
        let mut cfg = match identity {
            Some(key) => builder.with_client_cert_resolver(std::sync::Arc::new(
                rustls::sign::SingleCertAndKey::from(key),
            )),
            None => builder.with_no_client_auth(),
        };
        cfg.resumption = Resumption::disabled();
        cfg.enable_early_data = false;
        Some(TlsConnector::from(std::sync::Arc::new(cfg)))
    }

    pub(crate) fn new(setup: &Setup) -> Option<Self> {
        Some(Self {
            port: setup.port,
            tls: Self::connector(setup, None)?,
        })
    }

    pub(crate) async fn post<T: serde::de::DeserializeOwned>(
        &self,
        path: &str,
        value: serde_json::Value,
    ) -> Option<T> {
        self.request(path, value, 1024).await?.ok()
    }

    // Only a lost response can trigger a fresh pickup challenge. Protocol,
    // trust and validation errors are terminal, including non-200 replies.
    pub(crate) async fn request<T: serde::de::DeserializeOwned>(
        &self,
        path: &str,
        value: serde_json::Value,
        limit: usize,
    ) -> Option<Result<T, ()>> {
        let tcp = crate::channel::open(crate::channel::Route::Registration, self.port).await?;
        let stream = self
            .tls
            .connect(ServerName::try_from(HOST).ok()?, tcp)
            .await
            .ok()?;
        let (mut send, conn) = http1::Builder::new()
            .max_headers(16)
            .max_buf_size(8192)
            .handshake(TokioIo::new(stream))
            .await
            .ok()?;
        let req = Request::post(path)
            .header(header::HOST, format!("{HOST}:{}", self.port))
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::CONNECTION, "close")
            .body(Full::new(Bytes::from(serde_json::to_vec(&value).ok()?)))
            .ok()?;
        let receive = async {
            let mut rsp = match send.send_request(req).await {
                Ok(rsp) => rsp,
                Err(err) if lost_reply(&err) => return Some(Err(())),
                Err(_) => return None,
            };
            if rsp.status() != 200
                || rsp.headers().get(header::CONTENT_TYPE)? != "application/json"
                || rsp.headers().contains_key(header::CONTENT_ENCODING)
            {
                return None;
            }
            let mut data = Vec::new();
            while let Some(frame) = rsp.body_mut().frame().await {
                let part = match frame {
                    Ok(frame) => frame.into_data().ok()?,
                    Err(err) if lost_reply(&err) => return Some(Err(())),
                    Err(_) => return None,
                };
                if part.len() > limit - data.len() {
                    return None;
                }
                data.extend_from_slice(&part);
            }
            Some(Ok(serde_json::from_slice(&data).ok()?))
        };
        tokio::pin!(receive);
        tokio::select! {
            r = &mut receive => r,
            _ = conn => receive.await,
        }
    }
}

pub(crate) fn lost_reply(err: &hyper::Error) -> bool {
    if err.is_incomplete_message() || err.is_closed() {
        return true;
    }
    let mut cause = std::error::Error::source(err);
    while let Some(e) = cause {
        if let Some(io) = e.downcast_ref::<std::io::Error>() {
            use std::io::ErrorKind::{ConnectionReset, UnexpectedEof};
            return matches!(io.kind(), ConnectionReset | UnexpectedEof);
        }
        cause = e.source();
    }
    false
}

pub(crate) async fn enroll(setup: &Setup, key: &impl SigningKey) -> Option<(Receipt, [u8; 32])> {
    let client = Client::new(setup)?;
    let csr = make_csr(key)?;
    let c: Challenge = client
        .post(
            "/challenge",
            json!({"installation":setup.installation,"digest":sha(&csr)}),
        )
        .await?;
    if c.installation != setup.installation {
        return None;
    }
    let signature = key
        .sign(&transcript(&setup.installation, &c.id, &csr, &c.nonce)?)
        .ok()?;
    let r: Receipt = client
        .post(
            "/prove",
            json!({
                "id": c.id, "installation": setup.installation,
                "csr": csr, "nonce": c.nonce, "signature": signature
            }),
        )
        .await?;
    if r.id != c.id
        || r.code.len() != 8
        || !r
            .code
            .bytes()
            .all(|b| b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789".contains(&b))
    {
        return None;
    }
    Some((r, sha(&csr)))
}
