//! Disposable 05-A4-2b-1 device and isolated, keyless server verifier.
//! The executable has no MCP, certificate issuance or activation operation.
use http_body_util::{BodyExt, Full};
use hyper::{Request, body::Bytes, client::conn::http1, header};
use hyper_util::rt::TokioIo;
use rcgen::{
    CertificateParams, DistinguishedName, KeyPair, PKCS_ECDSA_P256_SHA256, PublicKeyData,
    SigningKey,
};
use ring::digest::{SHA256, digest};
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
use x509_parser::{certification_request::X509CertificationRequest, prelude::FromDer};
use yasna::models::ObjectIdentifier;

const HOST: &str = "mcp.example.com";
const MAX_CSR: usize = 4096;

fn sha(data: &[u8]) -> [u8; 32] {
    digest(&SHA256, data).as_ref().try_into().unwrap()
}

// Re-encode the one accepted PKCS#10 profile. No optional names, attributes,
// alternate algorithms, non-canonical lengths, trailing fields or extensions.
fn verified_spki(input: &[u8]) -> Option<&[u8]> {
    if input.len() > MAX_CSR {
        return None;
    }
    let (tail, req) = X509CertificationRequest::from_der(input).ok()?;
    let spki = &req.certification_request_info.subject_pki;
    let point = &spki.subject_public_key.data;
    if !tail.is_empty() || point.len() != 65 || point[0] != 4 {
        return None;
    }
    let canonical = yasna::construct_der(|writer| {
        writer.write_sequence(|outer| {
            outer.next().write_sequence(|info| {
                info.next().write_u8(0);
                info.next().write_sequence(|_| ());
                info.next().write_sequence(|key| {
                    key.next().write_sequence(|alg| {
                        alg.next()
                            .write_oid(&ObjectIdentifier::from_slice(&[1, 2, 840, 10045, 2, 1]));
                        alg.next()
                            .write_oid(&ObjectIdentifier::from_slice(&[1, 2, 840, 10045, 3, 1, 7]));
                    });
                    key.next().write_bitvec_bytes(point, point.len() * 8);
                });
                info.next()
                    .write_tagged_implicit(yasna::Tag::context(0), |w| w.write_set_of(|_| ()));
            });
            outer.next().write_sequence(|alg| {
                alg.next()
                    .write_oid(&ObjectIdentifier::from_slice(&[1, 2, 840, 10045, 4, 3, 2]));
            });
            let sig = &req.signature_value.data;
            outer.next().write_bitvec_bytes(sig, sig.len() * 8);
        })
    });
    if canonical != input {
        return None;
    }
    req.verify_signature().ok()?;
    Some(spki.raw)
}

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
    fn new(setup: &Setup) -> Option<Self> {
        let mut roots = RootCertStore::empty();
        roots
            .add(CertificateDer::from_pem_slice(setup.ca.as_bytes()).ok()?)
            .ok()?;
        let mut cfg =
            ClientConfig::builder_with_provider(rustls::crypto::ring::default_provider().into())
                .with_protocol_versions(&[&rustls::version::TLS13])
                .ok()?
                .with_root_certificates(roots)
                .with_no_client_auth();
        cfg.resumption = Resumption::disabled();
        Some(Self {
            port: setup.port,
            tls: TlsConnector::from(std::sync::Arc::new(cfg)),
        })
    }

    async fn post<T: serde::de::DeserializeOwned>(
        &self,
        path: &str,
        value: serde_json::Value,
    ) -> Option<T> {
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
            let mut rsp = send.send_request(req).await.ok()?;
            if rsp.status() != 200
                || rsp.headers().get(header::CONTENT_TYPE)? != "application/json"
                || rsp.headers().contains_key(header::CONTENT_ENCODING)
            {
                return None;
            }
            let mut data = Vec::new();
            while let Some(frame) = rsp.body_mut().frame().await {
                let part = frame.ok()?.into_data().ok()?;
                if part.len() > 1024 - data.len() {
                    return None;
                }
                data.extend_from_slice(&part);
            }
            serde_json::from_slice(&data).ok()
        };
        tokio::pin!(receive);
        tokio::select! {
            r = &mut receive => r,
            _ = conn => receive.await,
        }
    }
}

fn make_csr(key: &KeyPair) -> Option<Vec<u8>> {
    let mut params = CertificateParams::default();
    params.distinguished_name = DistinguishedName::new();
    Some(params.serialize_request(key).ok()?.der().to_vec())
}

async fn enroll(setup: Setup, key: &KeyPair) -> Option<serde_json::Value> {
    let client = Client::new(&setup)?;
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
    Some(
        json!({"id":r.id,"code":r.code,"peer":sha(&key.subject_public_key_info()),"digest":sha(&csr)}),
    )
}

async fn device() -> Option<()> {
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
    let setup = serde_json::from_slice(&data).ok()?;
    let key = KeyPair::generate_for(&PKCS_ECDSA_P256_SHA256).ok()?;
    let result = enroll(setup, &key).await?;
    pipe.write_all(&serde_json::to_vec(&result).ok()?)
        .await
        .ok()?;
    pipe.shutdown().await.ok()?;
    // Keep the key local through the approval test. A single end-of-test
    // byte is the only remaining operation. No general signing interface.
    if pipe.read_u8().await.ok()? != 0 {
        return None;
    }
    drop(key);
    Some(())
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> std::process::ExitCode {
    std::panic::set_hook(Box::new(|_| {}));
    let ok = match std::env::args().nth(1).as_deref() {
        Some("verify") => verify(),
        Some("device") => timeout(Duration::from_secs(8), device())
            .await
            .ok()
            .flatten(),
        _ => None,
    };
    if ok.is_some() {
        std::process::ExitCode::SUCCESS
    } else {
        std::process::ExitCode::FAILURE
    }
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
