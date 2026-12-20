//! One Windows enrollment, restart and first real read. Only public
//! settings cross the restart boundary. The DB owns issuance and grants.
use super::{faults::Trial, *};
use crate::{
    channel::{self, Route},
    completion::{self, State},
    device_tls, pickup, rpc,
    transport::Backend,
    wire::{self, Client, HOST, Setup},
};
use serde_json::json;
use std::{sync::Arc, time::Duration};
use tokio::{
    runtime::{Builder, Runtime},
    time::timeout,
};
use tokio_rustls::{
    TlsConnector,
    rustls::{pki_types::ServerName, sign::CertifiedKey},
};

fn runtime() -> Result<Runtime> {
    Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| "runtime")
}

pub(super) fn trust(s: &Setup) -> Result<Trust> {
    let installation = uuid::Uuid::parse_str(&s.installation).map_err(|_| "installation")?;
    let ca = s.issuer.clone().ok_or("device issuer")?;
    certificate::check_root(&ca).ok_or("issuer profile")?;
    let (Some([completion]), Some([reader])) = (s.completion.as_deref(), s.reads.as_deref()) else {
        return Err("roles");
    };
    if [s.port, *completion, *reader].contains(&0)
        || s.port == *completion
        || s.port == *reader
        || completion == reader
        || installation.to_string() != s.installation
        || installation.is_nil()
    {
        return Err("invalid setup");
    }
    let destination = sha(&serde_json::to_vec(&(HOST, s)).map_err(|_| "endpoint")?);
    Ok(Trust {
        binding: Binding {
            installation: *installation.as_bytes(),
            profile: destination[..16].try_into().unwrap(),
            destination,
            issuer: sha(&ca),
        },
        ca,
    })
}

async fn probe(s: &Setup) -> Result<()> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let tls = Client::connector(s, None).ok_or("server trust")?;
    let name = ServerName::try_from(HOST).unwrap();
    let open = || channel::open(Route::Registration, s.port);
    let check = |e: io::Error| -> Result<()> {
        if e.kind() == io::ErrorKind::InvalidData {
            Ok(())
        } else {
            Err("unverified TLS rejection")
        }
    };
    let wrong = ServerName::try_from("other.example.com").unwrap();
    match tls.connect(wrong, open().await.ok_or("bridge")?).await {
        Err(e) => check(e)?,
        Ok(_) => return Err("server name accepted"),
    }
    let wrong_tls = Client::with_root(s.issuer.clone().ok_or("issuer")?.into(), None)
        .ok_or("wrong root fixture")?;
    match wrong_tls
        .connect(name.clone(), open().await.ok_or("bridge")?)
        .await
    {
        Err(e) => check(e)?,
        Ok(_) => return Err("unrelated issuer accepted"),
    }
    let mut conn = tls
        .connect(name.clone(), open().await.ok_or("bridge")?)
        .await
        .map_err(|_| "registration TLS")?;
    let req = format!(
        "POST /challenge HTTP/1.1\r\nHost: {HOST}:{}\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}",
        s.completion.as_ref().unwrap()[0]
    );
    conn.write_all(req.as_bytes())
        .await
        .map_err(|_| "control send")?;
    conn.flush().await.map_err(|_| "control flush")?;
    let mut head = [0; 12];
    conn.read_exact(&mut head)
        .await
        .map_err(|_| "control receive")?;
    if &head != b"HTTP/1.1 403" {
        return Err("wrong authority accepted");
    }
    drop(conn);
    for (role, port) in [
        (Route::Completion, s.completion.as_ref().unwrap()[0]),
        (Route::Reader, s.reads.as_ref().unwrap()[0]),
    ] {
        let pipe = channel::open(role, port).await.ok_or("protected role")?;
        let mut stream = tls
            .connect(name.clone(), pipe)
            .await
            .map_err(|_| "protected handshake")?;
        match stream.read(&mut [0; 1]).await {
            Err(e) if e.kind() == io::ErrorKind::InvalidData => (),
            _ => return Err("expected client certificate alert"),
        }
    }
    Ok(())
}

pub(crate) fn integrate(exercise: bool) -> Result<()> {
    let rt = runtime()?;
    let data = rt
        .block_on(channel::control(json!("setup")))
        .ok_or("setup pipe")?;
    let setup: Setup = serde_json::from_value(data).map_err(|_| "setup format")?;
    trust(&setup)?;
    rt.block_on(async { timeout(Duration::from_secs(24), probe(&setup)).await })
        .map_err(|_| "TLS controls timed out")??;
    println!(
        "ok: fixed TLS roles, wrong authority, server name, issuer and absent client identity rejected"
    );
    if !exercise {
        return control("probe");
    }
    let case = std::env::var("DORACK_CASE").map_err(|_| "missing trial")?;
    let trial: Trial = serde_json::from_value(json!(case)).map_err(|_| "invalid trial")?;
    supervisor::integrated(&setup, trial)?;
    control("finish")
}

pub(super) fn control(action: &str) -> Result<()> {
    if runtime()?.block_on(channel::control(json!(action))) != Some(json!(true)) {
        return Err("coordinator check");
    }
    Ok(())
}

struct DeviceLink<'a> {
    provider: &'a cng::Provider,
    settings: &'a Setup,
    reference_hash: Digest,
    leaf: Option<Digest>,
    signer: Option<Platform>,
    rt: Runtime,
}
impl DeviceLink<'_> {
    fn tls(&mut self, original: &Original) -> Result<TlsConnector> {
        bound(original, self.leaf)?;
        let key = self.signer.take().ok_or("missing signer")?;
        let identity = CertifiedKey::new(
            vec![original.der.clone().into()],
            Arc::new(device_tls::Device(Arc::new(key))),
        );
        Client::connector(self.settings, Some(identity)).ok_or("mutual TLS")
    }
}
impl Device for DeviceLink<'_> {
    fn lookup(&mut self, id: &Digest) -> Result<Option<Digest>> {
        self.signer = None;
        if sha(id) != self.reference_hash {
            return Err("different reference");
        }
        let Some(key) = self.provider.lookup(id)? else {
            return Ok(None);
        };
        let signer = Platform::verified(key)?;
        let peer = sha(&signer.subject_public_key_info());
        self.signer = Some(signer);
        Ok(Some(peer))
    }
    fn complete(&mut self, method: Method, original: &Original) -> Reply {
        let Ok(tls) = self.tls(original) else {
            return Reply::Invalid;
        };
        let port = self.settings.completion.as_ref().unwrap()[0];
        let verb = if method == Method::Get {
            hyper::Method::GET
        } else {
            hyper::Method::POST
        };
        // Exactly one exchange per call. Store::drive owns any next step.
        let reply = match self.rt.block_on(async {
            timeout(
                Duration::from_secs(6),
                completion::exchange(&tls, port, verb),
            )
            .await
        }) {
            Err(_) => Reply::Timeout,
            Ok(None) => Reply::Invalid,
            Ok(Some(State::Complete)) => Reply::Status(204),
            Ok(Some(State::Pending)) => Reply::Status(202),
            Ok(Some(State::Denied)) => Reply::Status(403),
            Ok(Some(State::Unknown)) => Reply::Lost,
            Ok(Some(State::Unavailable)) => Reply::Status(503),
        };
        if faults::Receipt::observe(method, reply).is_err() {
            return Reply::Invalid;
        }
        reply
    }
}

async fn enroll(s: &Setup, key: &Platform) -> Result<Original> {
    let (r, digest) = wire::enroll(s, key).await.ok_or("registration proof")?;
    if r.ticket.is_none() {
        return Err("no pickup ticket");
    }
    let approval =
        json!({"id":r.id,"code":r.code,"peer":sha(&key.subject_public_key_info()),"digest":digest});
    if channel::control(approval).await != Some(json!(true)) {
        return Err("fixture approval");
    }
    let (der, expected) = pickup::receive(s, &r, key)
        .await
        .ok_or("certificate pickup")?;
    Ok(Original {
        fingerprint: sha(&der),
        der,
        serial: expected.serial,
        start: expected.start,
        end: expected.end,
    })
}

pub(super) fn register(
    run: Digest,
    file: store::Receipt,
    provider: &cng::Provider,
    id: Digest,
    s: Setup,
    trial: Trial,
) -> Result<()> {
    let trust = trust(&s)?;
    let dir = std::env::current_dir().map_err(|_| "directory")?;
    let mut store = Store::lock(&dir, &trust)?;
    let mut device = DeviceLink {
        provider,
        settings: &s,
        reference_hash: sha(&id),
        leaf: None,
        signer: None,
        rt: runtime()?,
    };
    let plan = store.plan(id, &mut device)?;
    let key = create_and_hand_off(run, file, provider, id)?;
    plan.bind(sha(&key.subject_public_key_info()), &mut device)?;
    let original = device
        .rt
        .block_on(async { timeout(Duration::from_secs(24), enroll(&s, &key)).await })
        .map_err(|_| "enrollment timeout")??;
    device.leaf = Some(original.fingerprint);
    let pins = Pins {
        trust: trust.clone(),
        reference_hash: device.reference_hash,
        original: device.leaf,
    };
    send(io::stdout().lock(), &Event::Pinned(Box::new(pins.clone())))?;
    if receive::<Digest>(io::stdin().lock())? != original.fingerprint {
        return Err("missing pin acknowledgement");
    }
    let snapshot = std::cell::RefCell::new(None);
    let interrupt = |stage, point| {
        // The final request cannot leave until the coordinator has committed
        // the stop. The store has already read back its spent marker.
        if trial == Trial::StopRetry && (stage, point) == (Stage::Spent, Point::AfterVerify) {
            return control("spent");
        }
        if trial.stop() == Some((stage, point)) {
            return checkpoint(&pins);
        }
        if trial.restore() && stage == Stage::Sent && point == Point::AfterVerify {
            *snapshot.borrow_mut() = Some(Store::snapshot_sent(&dir, &trust)?);
        }
        Ok(())
    };
    store.checkpoint = &interrupt;
    let outcome = store.submit(original, &mut device)?;
    if trial.hold() || trial.stop().is_some() || outcome != trial.creator().0 {
        return Err("unexpected creator outcome");
    }
    verify_stage(&store, &outcome)?;
    if trial.restore() {
        let data = snapshot.borrow();
        store.restore_fixture(data.as_deref().ok_or("missing snapshot")?)?;
    }
    send(io::stdout().lock(), &Event::Finished(Box::new(pins)))
}

fn verify_stage(store: &Store<'_>, outcome: &Outcome) -> Result<Profile> {
    let current = store.read()?.ok_or("missing current file")?;
    let stage = match outcome {
        Outcome::Ready => Stage::Confirmed,
        Outcome::Exhausted => Stage::Spent,
        Outcome::Denied => Stage::Refused,
        Outcome::Pending => Stage::Sent,
        _ => return Err("unexpected recovery action"),
    };
    if current.stage != stage {
        return Err("wrong saved stage");
    }
    Ok(current)
}

pub(super) fn resume(pins: Pins, s: Setup, trial: Trial) -> Result<()> {
    let trust = trust(&s)?;
    if pins.trust.binding != trust.binding || pins.trust.ca != trust.ca {
        return Err("installation changed");
    }
    let dir = std::env::current_dir().map_err(|_| "directory")?;
    let store = Store::lock(&dir, &trust)?;
    let active = store.read()?.ok_or("missing profile")?;
    if active.stage != trial.recovery().0 {
        return Err("unconfirmed registration");
    }
    let original = active.original.as_ref().ok_or("original missing")?;
    bound(original, pins.original)?;
    let provider = cng::Provider::restart()?;
    let mut device = DeviceLink {
        provider: &provider,
        settings: &s,
        reference_hash: pins.reference_hash,
        leaf: pins.original,
        signer: None,
        rt: runtime()?,
    };
    let outcome = store.resume(&mut device)?;
    if outcome != trial.recovery().1 {
        return Err("unexpected recovery outcome");
    }
    let current = verify_stage(&store, &outcome)?;
    let original = current.original.as_ref().ok_or("no current original")?;
    bound(original, pins.original)?;
    if current.reference != active.reference || current.peer != active.peer {
        return Err("binding changed");
    }
    if outcome != Outcome::Ready {
        return send(io::stdout().lock(), &Event::Blocked);
    }
    // A status exchange consumes the old TLS signer. Verify a fresh handle
    // against the newly read confirmed file under the same exclusive lock.
    if device.lookup(&current.reference)? != current.peer {
        return Err("current key");
    }
    store.require_current(&current)?;
    let backend =
        Backend::connected(s.reads.as_deref().unwrap(), device.tls(original)?).ok_or("reader")?;
    send(io::stdout().lock(), &Event::Serving)?;
    device.rt.block_on(rpc::serve(backend));
    // A rejected session must never turn a confirmed registration into
    // a refused one. Recheck the protected file after the worker sees EOF.
    store.require_current(&current)
}
