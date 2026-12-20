//! Disposable 05-A4-2b-1 device and isolated, keyless server verifier.
//! Only first-read mode starts MCP, after confirmed enrollment.
use http_body_util::{BodyExt, Full};
use hyper::{Request, body::Bytes, client::conn::http1, header};
use hyper_util::rt::TokioIo;
use rcgen::{
    CertificateParams, DistinguishedName, KeyPair, PKCS_ECDSA_P256_SHA256, PublicKeyData,
    SigningKey,
};
use serde::Deserialize;
use serde_json::json;
use std::{
    io::{Read, Write},
    time::Duration,
};
use tokio::{net::TcpStream, time::timeout};
use tokio_rustls::{
    TlsConnector,
    rustls::{
        self, ClientConfig, RootCertStore,
        client::Resumption,
        pki_types::{CertificateDer, ServerName, pem::PemObject},
    },
};
use uuid::Uuid;
mod csr;
use csr::{MAX_CSR, sha, verified_spki};
#[cfg(feature = "issuer")]
mod certificate;
#[cfg(feature = "issuer")]
mod completion;
#[cfg(feature = "issuer")]
mod pickup;
#[cfg(feature = "issuer")]
mod rpc;
#[cfg(feature = "issuer")]
mod transport;
#[cfg(feature = "issuer")]
use transport::Backend;
const HOST: &str = "mcp.example.com";

// A bounded subprocess. Only verified public DER goes to the parent pipe.
fn verify() -> Option<()> {
    let mut input = Vec::new();
    std::io::stdin()
        .take(MAX_CSR as u64 + 1)
        .read_to_end(&mut input)
        .ok()?;
    std::io::stdout().write_all(verified_spki(&input)?).ok()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Setup {
    port: u16,
    ca: String,
    installation: String,
    #[cfg(feature = "issuer")]
    issuer: Option<Vec<u8>>,
    #[cfg(feature = "issuer")]
    completion: Option<Vec<u16>>,
    #[cfg(feature = "issuer")]
    reads: Option<Vec<u16>>,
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
struct Receipt {
    id: String,
    code: String,
    #[cfg(feature = "issuer")]
    ticket: Option<[u8; 32]>,
}

fn transcript(install: &str, id: &str, csr: &[u8], nonce: &[u8; 32]) -> Option<Vec<u8>> {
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

struct Client {
    port: u16,
    tls: TlsConnector,
}
impl Client {
    fn connector(
        setup: &Setup,
        identity: Option<rustls::sign::CertifiedKey>,
    ) -> Option<TlsConnector> {
        let mut roots = RootCertStore::empty();
        roots
            .add(CertificateDer::from_pem_slice(setup.ca.as_bytes()).ok()?)
            .ok()?;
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

    fn new(setup: &Setup) -> Option<Self> {
        Some(Self {
            port: setup.port,
            tls: Self::connector(setup, None)?,
        })
    }

    async fn post<T: serde::de::DeserializeOwned>(
        &self,
        path: &str,
        value: serde_json::Value,
    ) -> Option<T> {
        self.request(path, value, 1024).await?.ok()
    }

    // Only a lost response can trigger a fresh pickup challenge. Protocol,
    // trust and validation errors are terminal, including non-200 replies.
    async fn request<T: serde::de::DeserializeOwned>(
        &self,
        path: &str,
        value: serde_json::Value,
        limit: usize,
    ) -> Option<Result<T, ()>> {
        let tcp = TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, self.port))
            .await
            .ok()?;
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

fn lost_reply(err: &hyper::Error) -> bool {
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

fn make_csr(key: &KeyPair) -> Option<Vec<u8>> {
    let mut params = CertificateParams::default();
    params.distinguished_name = DistinguishedName::new();
    Some(params.serialize_request(key).ok()?.der().to_vec())
}

async fn enroll(setup: &Setup, key: &KeyPair) -> Option<(Receipt, [u8; 32])> {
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
            let der = pickup::receive(&setup, &r, &key).await?;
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
