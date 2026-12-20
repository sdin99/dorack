//! The Windows profile calls only exchange. It owns its retry budget.
use crate::wire::{HOST, lost_reply};
#[cfg(feature = "issuer")]
use crate::{
    device_tls::Device,
    wire::{Client, Setup},
};
use http_body_util::{BodyExt, Empty};
use hyper::{Method, Request, body::Bytes, client::conn::http1, header};
use hyper_util::rt::TokioIo;
#[cfg(feature = "issuer")]
use rcgen::KeyPair;
#[cfg(feature = "issuer")]
use std::{process::ExitCode, sync::Arc, time::Duration};
#[cfg(feature = "issuer")]
use tokio::time::timeout;
#[cfg(feature = "issuer")]
use tokio_rustls::rustls::{pki_types::CertificateDer, sign::CertifiedKey};
use tokio_rustls::{TlsConnector, rustls::pki_types::ServerName};

#[derive(PartialEq)]
pub(crate) enum State {
    Complete,
    Pending,
    Unknown,
    Unavailable,
    Denied,
}

pub(crate) async fn exchange(tls: &TlsConnector, port: u16, method: Method) -> Option<State> {
    let tcp = crate::channel::open(crate::channel::Route::Completion, port).await?;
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
            503 => Some(State::Unavailable),
            _ => None,
        }
    };
    tokio::pin!(read);
    tokio::select! { r=&mut read=>r, _=conn=>read.await }
}

#[cfg(feature = "issuer")]
async fn complete(tls: &TlsConnector, port: u16) -> Option<State> {
    for attempt in 0..2 {
        let outcome = timeout(Duration::from_secs(6), exchange(tls, port, Method::POST))
            .await
            .unwrap_or(Some(State::Unknown))?;
        match outcome {
            State::Unknown | State::Unavailable => {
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

#[cfg(feature = "issuer")]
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
        State::Pending | State::Unknown | State::Unavailable => ExitCode::from(2),
    })
}
