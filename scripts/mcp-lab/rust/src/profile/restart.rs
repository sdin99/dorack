//! Windows-only restart lab. Scripted peer or an opt-in disposable Docker peer.
//! Only the supervisor may delete a key after the creator hands it off.
#[cfg(feature = "windows-live")]
mod faults;
#[cfg(feature = "windows-live")]
mod live;
mod supervisor;
use super::{store::Point, *};
use crate::{
    certificate, cng, fresh,
    key_checks::{self, Platform},
};
#[cfg(feature = "windows-live")]
pub(crate) use live::integrate;
use rcgen::{Issuer, KeyPair, PKCS_ECDSA_P256_SHA256, PublicKeyData};
use std::io::{self, Read, Write};

pub(crate) use supervisor::Cleanup;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
enum Case {
    #[cfg(feature = "windows-live")]
    Integrated(faults::Trial),
    Normal,
    Bound,
    Stored,
    Sent,
    Lost,
    BeforeConfirm,
    Spent,
    RetryLost,
    Corrupt,
    Substitute,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Claim {
    run: Digest,
    account: Digest,
    scope: String,
    id: Digest,
    point_hash: Digest,
}
const SCOPE: &str = "Microsoft Platform Crypto Provider/current-user/Dorack-Lab-3b2";

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Pins {
    trust: Trust,
    reference_hash: Digest,
    original: Option<Digest>,
}

#[derive(Serialize, Deserialize)]
enum Event {
    #[cfg(feature = "windows-live")]
    Pinned(Box<Pins>),
    #[cfg(feature = "windows-live")]
    Received(faults::Receipt),
    #[cfg(feature = "windows-live")]
    Blocked,
    #[cfg(feature = "windows-live")]
    Serving,
    Created(Claim),
    HandedOff,
    Checkpoint(Box<Pins>),
    Finished(Box<Pins>),
    Verified(Report),
}

#[derive(Debug, Serialize, Deserialize)]
enum Report {
    DamagedProfileRejected,
    ReplacementRejected,
    Reconcile,
    ReadyAfterExplicitProof,
    StatusAndLastPost,
    AlreadyComplete,
    NoPostRemaining,
}

// Dedicated anonymous pipes only. No certificate DER for the device, key
// reference or signing input is passed to the recovering process.
fn send(mut output: impl Write, value: &impl Serialize) -> Result<()> {
    let mut data = serde_json::to_vec(value).map_err(|_| "encode")?;
    data.push(b'\n');
    output
        .write_all(&data)
        .and_then(|_| output.flush())
        .map_err(|_| "send")
}
fn receive<T: serde::de::DeserializeOwned>(input: impl io::BufRead) -> Result<T> {
    use std::io::BufRead;
    let mut data = Vec::new();
    input
        .take(8192)
        .read_until(b'\n', &mut data)
        .map_err(|_| "pipe")?;
    if data.pop() != Some(b'\n') {
        return Err("incomplete frame");
    }
    serde_json::from_slice(&data).map_err(|_| "decode")
}
pub(crate) fn run(mode: &str) -> Result<()> {
    match mode {
        #[cfg(feature = "windows-live")]
        "--check-mcp" => supervisor::rpc_control(),
        "--restart" => supervisor::suite(),
        "--register-child" => {
            let (run, case, path): (Digest, Case, std::path::PathBuf) =
                receive(io::stdin().lock())?;
            register(run, case, store::Receipt::new(&path)?)
        }
        "--resume-child" => {
            let (pins, case) = receive(io::stdin().lock())?;
            #[cfg(feature = "windows-live")]
            if let Case::Integrated(trial) = case {
                let settings = receive(io::stdin().lock())?;
                return live::resume(pins, settings, trial);
            }
            let result = resume(pins, case)?;
            send(io::stdout().lock(), &Event::Verified(result))
        }
        _ => Err("restart mode"),
    }
}

fn authority() -> Result<(rcgen::CertificateParams, KeyPair, Vec<u8>)> {
    let t = now();
    let params = certificate::root(t - 60, t + 3600).ok_or("fixture root")?;
    let key = KeyPair::generate_for(&PKCS_ECDSA_P256_SHA256).map_err(|_| "fixture issuer")?;
    let ca = params
        .self_signed(&key)
        .map_err(|_| "fixture root signing")?
        .der()
        .to_vec();
    Ok((params, key, ca))
}
fn issue(
    key: &impl PublicKeyData,
    issuer: &Issuer<'_, impl rcgen::SigningKey>,
) -> Result<Original> {
    let serial = format!("01{}", hex(&fresh()?[..16]));
    let t = now();
    let (start, end) = (t - 5, t + 600);
    let der = certificate::leaf(start, end, &serial)
        .ok_or("fixture leaf")?
        .signed_by(key, issuer)
        .map_err(|_| "fixture signing")?
        .der()
        .to_vec();
    Ok(Original {
        fingerprint: sha(&der),
        der,
        serial,
        start,
        end,
    })
}
fn bound(original: &Original, pin: Option<Digest>) -> Result<()> {
    if pin != Some(sha(&original.der)) || pin != Some(original.fingerprint) {
        return Err("original replaced");
    }
    Ok(())
}

struct Lab<'a> {
    provider: &'a cng::Provider,
    pins: &'a Pins,
    key: Option<Platform>,
    case: Case,
    recovering: bool,
    calls: Vec<Method>,
}
impl<'a> Lab<'a> {
    fn new(provider: &'a cng::Provider, pins: &'a Pins, case: Case, recovering: bool) -> Self {
        Self {
            provider,
            pins,
            case,
            recovering,
            key: None,
            calls: vec![],
        }
    }
    fn authenticate(&mut self, original: &Original) -> Result<()> {
        bound(original, self.pins.original)?;
        let key = self.key.take().ok_or("missing verified handle")?;
        // Use a different ephemeral issuer for the test server. The original
        // device CA's private key is never needed on recovery.
        let (params, server_key, root) = authority()?;
        key_checks::mutual_tls(
            key,
            original.der.clone().into(),
            self.pins.trust.ca.clone().into(),
            root.into(),
            &Issuer::from_params(&params, &server_key),
        )
    }
}
impl Device for Lab<'_> {
    fn lookup(&mut self, id: &Digest) -> Result<Option<Digest>> {
        self.key = None;
        if sha(id) != self.pins.reference_hash {
            return Err("foreign reference");
        }
        let Some(key) = self.provider.lookup(id)? else {
            return Ok(None);
        };
        let verified = Platform::verified(key)?;
        let peer = sha(&verified.subject_public_key_info());
        self.key = Some(verified);
        Ok(Some(peer))
    }
    fn complete(&mut self, method: Method, original: &Original) -> Reply {
        use Case::*;
        use Method::*;
        if self.authenticate(original).is_err() {
            return Reply::Invalid;
        }
        self.calls.push(method);
        if self.recovering {
            return match (self.case, self.calls.as_slice()) {
                (Stored | Sent | Spent, [Get]) => Reply::Status(202),
                (Stored | Sent, [Get, Post]) | (Lost | BeforeConfirm | RetryLost, [Get]) => {
                    Reply::Status(204)
                }
                _ => Reply::Invalid,
            };
        }
        match (self.case, self.calls.as_slice()) {
            (Normal | BeforeConfirm | Corrupt | Substitute, [Post]) => Reply::Status(204),
            (Spent, [Post]) => Reply::Timeout,
            (RetryLost, [Post]) => Reply::Lost,
            (Spent | RetryLost, [Post, Get]) => Reply::Status(202),
            (Lost, [Post]) | (RetryLost, [Post, Get, Post]) => {
                let _ = checkpoint(self.pins);
                Reply::Invalid
            }
            _ => Reply::Invalid,
        }
    }
}

fn checkpoint(pins: &Pins) -> Result<()> {
    send(
        io::stdout().lock(),
        &Event::Checkpoint(Box::new(pins.clone())),
    )?;
    // Block at the exact boundary, holding the profile lock. The supervisor
    // must terminate us here. A closed pipe alone is never a passing case.
    let _ = io::stdin().read_exact(&mut [0]);
    Err("interrupted checkpoint")
}

fn register(run: Digest, case: Case, file: store::Receipt) -> Result<()> {
    use Case::*;
    let provider = cng::Provider::restart()?;
    let id = fresh()?;
    #[cfg(feature = "windows-live")]
    if let Integrated(trial) = case {
        let settings = receive(io::stdin().lock())?;
        return live::register(run, file, &provider, id, settings, trial);
    }
    let (params, key, ca) = authority()?;
    let trust = Trust {
        binding: Binding {
            installation: fresh()?[..16].try_into().unwrap(),
            profile: fresh()?[..16].try_into().unwrap(),
            destination: sha(b"mcp.example.com"),
            issuer: sha(&ca),
        },
        ca,
    };
    let mut pins = Pins {
        trust,
        reference_hash: sha(&id),
        original: None,
    };
    let root = std::env::current_dir().map_err(|_| "directory")?;
    let mut store = Store::lock(&root, &pins.trust)?;
    let creation = store.plan(id, &mut Lab::new(&provider, &pins, case, false))?;
    let platform = create_and_hand_off(run, file, &provider, id)?;
    let peer = sha(&platform.subject_public_key_info());
    creation.bind(peer, &mut Lab::new(&provider, &pins, case, false))?;
    if case == Bound {
        return checkpoint(&pins);
    }
    let issuer = Issuer::from_params(&params, &key);
    let original = issue(&platform, &issuer)?;
    pins.original = Some(original.fingerprint);
    let stop = |stage, point| {
        if matches!(
            (case, stage, point),
            (Stored, Stage::Stored, Point::AfterVerify)
                | (Sent, Stage::Sent, Point::AfterVerify)
                | (Spent, Stage::Spent, Point::AfterVerify)
                | (BeforeConfirm, Stage::Confirmed, Point::BeforeWrite)
        ) {
            return checkpoint(&pins);
        }
        Ok(())
    };
    store.checkpoint = &stop;
    let mut device = Lab::new(&provider, &pins, case, false);
    if store.submit(original, &mut device)? != Outcome::Ready || device.calls != [Method::Post] {
        return Err("fixture registration");
    }
    match case {
        Corrupt => store.damage_fixture()?,
        Substitute => {
            let prev = store.read()?.ok_or("missing fixture")?;
            let mut next = prev.clone();
            next.original = Some(issue(&platform, &issuer)?);
            store.save(Some(&prev), &next)?;
        }
        Normal => (),
        _ => return Err("missed interruption"),
    }
    send(
        io::stdout().lock(),
        &Event::Finished(Box::new(pins.clone())),
    )
}

fn create_and_hand_off(
    run: Digest,
    file: store::Receipt,
    provider: &cng::Provider,
    id: Digest,
) -> Result<Platform> {
    let owner = provider.create(&id)?;
    provider.prepare(&owner, &id)?;
    let point = owner.key().public()?;
    let persisted = provider.lookup(&id)?.ok_or("missing persisted key")?;
    if persisted.public()? != point {
        return Err("different key");
    }
    let platform = Platform::verified(persisted)?;
    let receipt = Claim {
        run,
        account: cng::account()?,
        scope: SCOPE.into(),
        id,
        point_hash: sha(&point),
    };
    let expected = serde_json::to_vec(&receipt).map_err(|_| "receipt encoding")?;
    send(io::stdout().lock(), &Event::Created(receipt))?;
    if receive::<Digest>(io::stdin().lock())? != run {
        return Err("receipt acknowledgement");
    }
    file.check(&expected)?;
    drop(file);
    owner.hand_off();
    send(io::stdout().lock(), &Event::HandedOff)?;
    Ok(platform)
}

fn resume(pins: Pins, case: Case) -> Result<Report> {
    use Case::*;
    use Method::*;
    let provider = cng::Provider::restart()?;
    let root = std::env::current_dir().map_err(|_| "directory")?;
    let store = Store::lock(&root, &pins.trust)?;
    let active = store.read();
    if case == Corrupt {
        return match active {
            Err("profile protection") => Ok(Report::DamagedProfileRejected),
            _ => Err("corruption control"),
        };
    }
    let current = active?.ok_or("missing profile")?;
    let stage = match case {
        Bound => Stage::Bound,
        Stored => Stage::Stored,
        Sent | Lost | BeforeConfirm => Stage::Sent,
        Spent | RetryLost => Stage::Spent,
        Normal | Substitute => Stage::Confirmed,
        Corrupt => return Err("expected damage"),
        #[cfg(feature = "windows-live")]
        Integrated(_) => return Err("wrong transport"),
    };
    if current.stage != stage {
        return Err("unexpected restart stage");
    }
    if let Some(original) = current.original.as_ref() {
        let check = bound(original, pins.original);
        if case == Substitute {
            return if check == Err("original replaced") {
                Ok(Report::ReplacementRejected)
            } else {
                Err("substitution control")
            };
        }
        check?;
    }
    let mut device = Lab::new(&provider, &pins, case, true);
    let result = store.resume(&mut device)?;
    let (expected, calls, report): (Outcome, &[Method], Report) = match case {
        Bound => (Outcome::ReconcileRegistration, &[], Report::Reconcile),
        Normal => (Outcome::Ready, &[], Report::ReadyAfterExplicitProof),
        Stored | Sent => (Outcome::Ready, &[Get, Post], Report::StatusAndLastPost),
        Lost | BeforeConfirm | RetryLost => (Outcome::Ready, &[Get], Report::AlreadyComplete),
        Spent => (Outcome::Exhausted, &[Get], Report::NoPostRemaining),
        _ => return Err("invalid control"),
    };
    if result != expected || device.calls != calls {
        return Err("unexpected recovery sequence");
    }
    if result == Outcome::Ready {
        let p = store.read()?.ok_or("missing confirmed profile")?;
        if p.stage != Stage::Confirmed || p.peer != device.lookup(&p.reference)? {
            return Err("confirmation");
        }
        let original = p.original.as_ref().ok_or("missing original")?;
        // A distinct explicit test operation, after verifying startup made no
        // unsolicited request on an already confirmed profile.
        store.require_current(&p)?;
        device.authenticate(original)?;
    }
    Ok(report)
}
