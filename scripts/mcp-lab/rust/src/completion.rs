//! Only the existing in-memory registration key may sign the TLS handshake.
use super::{Client, HOST, KeyPair, Setup, SigningKey as _, lost_reply};
use http_body_util::{BodyExt, Empty};
use hyper::{Method, Request, body::Bytes, client::conn::http1, header};
use hyper_util::rt::TokioIo;
use std::{fmt, process::ExitCode, sync::Arc, time::Duration};
use tokio::{net::TcpStream, time::timeout};
use tokio_rustls::{
    TlsConnector,
    rustls::{
        self, SignatureAlgorithm, SignatureScheme,
        pki_types::{CertificateDer, ServerName},
        sign::{CertifiedKey, Signer, SigningKey},
    },
};

struct Device(Arc<KeyPair>);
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

#[derive(PartialEq)]
enum State {
    Complete,
    Pending,
    Unknown,
    Denied,
}

async fn exchange(tls: &TlsConnector, port: u16, method: Method) -> Option<State> {
    let tcp = TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, port))
        .await
        .ok()?;
    let stream = tls
        .connect(ServerName::try_from(HOST).ok()?, tcp)
        .await
        .ok()?;
    let (mut sender, conn) = http1::Builder::new()
        .max_headers(12)
        .max_buf_size(8192)
        .handshake(TokioIo::new(stream))
        .await
        .ok()?;
    let query = method == Method::GET;
    let req = Request::builder()
        .method(method)
        .uri("/complete")
        .header(header::HOST, format!("{HOST}:{port}"))
        .header(header::CONNECTION, "close")
        .body(Empty::<Bytes>::new())
        .ok()?;
    let read = async {
        let mut rsp = match sender.send_request(req).await {
            Ok(r) => r,
            Err(e) if lost_reply(&e) => return Some(State::Unknown),
            Err(_) => return None,
        };
        if rsp.headers().get(header::CACHE_CONTROL)? != "no-store"
            || rsp.headers().contains_key(header::TRANSFER_ENCODING)
            || rsp.headers().contains_key(header::CONTENT_ENCODING)
            || rsp.body_mut().frame().await.is_some()
        {
            return None;
        }
        match rsp.status().as_u16() {
            204 => Some(State::Complete),
            202 if query => Some(State::Pending),
            403 => Some(State::Denied),
            503 => Some(State::Unknown),
            _ => None,
        }
    };
    tokio::pin!(read);
    tokio::select! { r=&mut read=>r, _=conn=>read.await }
}

async fn complete(tls: &TlsConnector, port: u16) -> Option<State> {
    for attempt in 0..2 {
        let outcome = timeout(Duration::from_secs(6), exchange(tls, port, Method::POST))
            .await
            .unwrap_or(Some(State::Unknown))?;
        match outcome {
            State::Unknown => {
                let status = timeout(Duration::from_secs(3), exchange(tls, port, Method::GET))
                    .await
                    .ok()
                    .flatten()
                    .unwrap_or(State::Unknown);
                if status == State::Pending && attempt == 0 {
                    continue;
                }
                return Some(status);
            }
            other => return Some(other),
        }
    }
    None
}

pub(super) async fn run(
    setup: &Setup,
    ports: &[u16],
    key: KeyPair,
    der: Vec<u8>,
) -> Option<ExitCode> {
    let identity = CertifiedKey::new(
        vec![CertificateDer::from(der)],
        Arc::new(Device(Arc::new(key))),
    );
    let tls = Client::connector(setup, Some(identity))?;
    let backend = if let Some(reads) = &setup.reads {
        if reads.iter().any(|p| *p == setup.port || ports.contains(p)) {
            return None;
        }
        let backend = super::Backend::connected(reads, tls.clone())?;
        // Negative control: the correct leaf alone must not earn a session.
        if !backend.denied_before_completion().await {
            return None;
        }
        Some(backend)
    } else {
        None
    };
    let state = match ports {
        [port] => complete(&tls, *port).await,
        [a, b] if a != b => {
            let (x, y) = tokio::join!(complete(&tls, *a), complete(&tls, *b));
            if x? == State::Complete { y } else { None }
        }
        _ => None,
    }?;
    Some(match state {
        State::Complete => {
            if let Some(backend) = backend {
                drop(tokio::net::UnixStream::connect("ready.sock").await.ok()?);
                super::rpc::serve(backend).await;
            }
            ExitCode::SUCCESS
        }
        State::Denied => ExitCode::FAILURE,
        State::Pending | State::Unknown => ExitCode::from(2),
    })
}
