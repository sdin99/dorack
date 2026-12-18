//! Test transport, confined to loopback. No URL parser, redirects, proxy
//! discovery, system trust roots, connection pool or transparent retries.
use http_body_util::{BodyExt, Empty};
use hyper::{Request, body::Bytes, client::conn::http1, header};
use hyper_util::rt::TokioIo;
use serde::Deserialize;
use serde_json::Value;
use std::{
    io::Read,
    os::unix::net::UnixStream,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::{net::TcpStream, sync::Mutex};
use tokio_rustls::{
    TlsConnector,
    rustls::{
        self, ClientConfig, RootCertStore,
        client::Resumption,
        pki_types::{CertificateDer, PrivateKeyDer, ServerName, pem::PemObject},
    },
};

const NAME: &str = "mcp.example.com";
const SESSION: &str = "/internal/mcp/v1/session";
const SUMMARY: &str = "/internal/mcp/v1/status-summary";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Identity {
    port: u16,
    ca: String,
    cert: String,
    key: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Issued {
    token: String,
    expires_in_ms: u64,
    count: u32,
    revision: i32,
    generation: i32,
}

struct Session {
    token: String,
    count: u32,
    renew_at: Instant,
    expires: Instant,
}

impl Session {
    fn parse(body: &[u8], started: Instant) -> Option<Self> {
        let v: Issued = serde_json::from_slice(body).ok()?;
        let suffix = v.token.strip_prefix("dorack_mcp_")?;
        if suffix.len() != 43
            || !suffix
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
            || !(1..=10000).contains(&v.count)
            || !(1..=300_000).contains(&v.expires_in_ms)
            || v.revision < 1
            || v.generation < 0
        {
            return None;
        }
        // Start the relative lifetime before the request, never on receipt.
        let ttl = Duration::from_millis(v.expires_in_ms);
        let expires = started + ttl;
        let renew_at = expires - (ttl / 4).min(Duration::from_secs(2));
        (Instant::now() < renew_at).then_some(Self {
            token: v.token,
            count: v.count,
            renew_at,
            expires,
        })
    }
}

pub struct Backend {
    port: u16,
    tls: TlsConnector,
    cached: Mutex<Option<Arc<Session>>>,
}

impl Backend {
    pub const NAME: &str = "dorack-mcp-lab";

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
        Some(Self {
            port: id.port,
            tls: TlsConnector::from(Arc::new(cfg)),
            cached: Mutex::new(None),
        })
    }

    pub fn timeout(&self) -> Duration {
        Duration::from_secs(5)
    }

    async fn request(&self, session: Option<&Session>) -> Option<(u16, Vec<u8>)> {
        let tcp = TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, self.port))
            .await
            .ok()?;
        let stream = self
            .tls
            .connect(ServerName::try_from(NAME).ok()?, tcp)
            .await
            .ok()?;
        let (mut sender, connection) = http1::Builder::new()
            .max_headers(32)
            .max_buf_size(8192)
            .handshake::<_, Empty<Bytes>>(TokioIo::new(stream))
            .await
            .ok()?;
        let mut builder = if let Some(s) = session {
            Request::get(SUMMARY).header(header::AUTHORIZATION, format!("Bearer {}", s.token))
        } else {
            Request::post(SESSION).header(header::CONTENT_LENGTH, "0")
        };
        builder = builder
            .header(header::HOST, format!("{}:{}", NAME, self.port))
            .header(header::CONNECTION, "close");
        let request = builder.body(Empty::new()).ok()?;
        let response = async {
            let mut r = sender.send_request(request).await.ok()?;
            let code = r.status().as_u16();
            if code != 200 {
                return Some((code, Vec::new()));
            }
            let mut types = r.headers().get_all(header::CONTENT_TYPE).iter();
            if types.next()?.to_str().ok()? != "application/json"
                || types.next().is_some()
                || r.headers().contains_key(header::CONTENT_ENCODING)
            {
                return None;
            }
            let mut body = Vec::new();
            while let Some(frame) = r.body_mut().frame().await {
                let part = frame.ok()?.into_data().ok()?;
                if part.len() > 1024 - body.len() {
                    return None;
                }
                body.extend_from_slice(&part);
            }
            Some((code, body))
        };
        // Poll the connection in this task. Cancellation drops the socket
        // even when the server is still waiting for an inventory lock.
        tokio::pin!(response);
        tokio::select! {
            r = &mut response => r,
            _ = connection => response.await,
        }
    }

    async fn session(&self) -> Option<Arc<Session>> {
        // Share refresh across concurrent callers. No background renewal.
        let mut cached = self.cached.lock().await;
        if let Some(s) = cached.as_ref().filter(|s| Instant::now() < s.renew_at) {
            return Some(s.clone());
        }
        *cached = None;
        let started = Instant::now();
        let (200, body) = self.request(None).await? else {
            return None;
        };
        let s = Arc::new(Session::parse(&body, started)?);
        *cached = Some(s.clone());
        Some(s)
    }

    pub async fn read(&self) -> Option<Value> {
        let session = self.session().await?;
        let (code, body) = self.request(Some(&session)).await?;
        if matches!(code, 401 | 403) {
            let mut cached = self.cached.lock().await;
            if cached.as_ref().is_some_and(|s| Arc::ptr_eq(s, &session)) {
                *cached = None;
            }
        }
        if code != 200 || Instant::now() >= session.expires {
            return None;
        }
        super::summary(&body, session.count)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_metadata_is_bounded_and_fresh() {
        let now = Instant::now();
        let valid = serde_json::json!({
            "token": format!("dorack_mcp_{}", "a".repeat(43)),
            "count": 3, "generation": 0, "revision": 1, "expiresInMs": 5000
        });
        let bytes = valid.to_string();
        let s = Session::parse(bytes.as_bytes(), now).unwrap();
        assert_eq!(s.expires, now + Duration::from_secs(5));
        assert!(s.renew_at < s.expires);
        assert!(Session::parse(bytes.as_bytes(), now - Duration::from_secs(6)).is_none());
        for (key, value) in [
            ("expiresInMs", 300001),
            ("expiresInMs", 0),
            ("count", 10001),
            ("count", 0),
            ("revision", 0),
            ("generation", -1),
            ("extra", 1),
        ] {
            let mut bad = valid.clone();
            bad[key] = value.into();
            assert!(Session::parse(bad.to_string().as_bytes(), now).is_none());
        }
    }
}
