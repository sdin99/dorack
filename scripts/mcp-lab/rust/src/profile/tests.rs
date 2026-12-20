use super::store::Point;
use super::*;
use crate::certificate::{leaf, root};
use crate::csr::verified_spki;
use Method::{Get, Post};
use Reply::{Invalid, Lost, Status, Timeout};
use rcgen::{
    CertificateParams, DistinguishedName, Issuer, KeyPair, PKCS_ECDSA_P256_SHA256, PublicKeyData,
};
use ring::rand::{SecureRandom, SystemRandom};
use std::{collections::VecDeque, fs, path::PathBuf};

fn fresh<const N: usize>() -> [u8; N] {
    let mut bytes = [0; N];
    SystemRandom::new().fill(&mut bytes).unwrap();
    bytes
}

struct Mock {
    reference: Digest,
    peer: Option<Digest>,
    expected: Digest,
    replies: VecDeque<Reply>,
    calls: Vec<Method>,
}
impl Device for Mock {
    fn lookup(&mut self, reference: &Digest) -> Result<Option<Digest>> {
        if self.reference != *reference {
            return Err("unexpected key lookup");
        }
        Ok(self.peer)
    }
    fn complete(&mut self, method: Method, original: &Original) -> Reply {
        assert!(sha(&original.der) == self.expected);
        self.calls.push(method);
        self.replies.pop_front().expect("unexpected request")
    }
}

struct Lab {
    dir: PathBuf,
    trust: Trust,
    device: Mock,
    original: Original,
    peer: Digest,
}

impl Lab {
    fn new() -> Self {
        let base =
            PathBuf::from(std::env::var_os("DORACK_PROFILE_LAB").expect("use windows-profile.ps1"));
        let dir = base.join(hex(&fresh::<16>()));
        fs::create_dir(&dir).unwrap();
        let key = KeyPair::generate_for(&PKCS_ECDSA_P256_SHA256).unwrap();
        let mut request = CertificateParams::default();
        request.distinguished_name = DistinguishedName::new();
        let csr = request.serialize_request(&key).unwrap();
        let peer = sha(verified_spki(csr.der()).unwrap());
        assert!(sha(&key.subject_public_key_info()) == peer);
        let t = now();
        let ca_key = KeyPair::generate_for(&PKCS_ECDSA_P256_SHA256).unwrap();
        let params = root(t - 60, t + 3600).unwrap();
        let ca = params.self_signed(&ca_key).unwrap().der().to_vec();
        let issuer = Issuer::from_params(&params, &ca_key);
        let serial = format!("01{}", hex(&fresh::<16>()));
        let (start, end) = (t - 5, t + 600);
        let der = leaf(start, end, &serial)
            .unwrap()
            .signed_by(&key, &issuer)
            .unwrap()
            .der()
            .to_vec();
        let fingerprint = sha(&der);
        let binding = Binding {
            installation: fresh(),
            profile: fresh(),
            destination: sha(b"mcp.example.com"),
            issuer: sha(&ca),
        };
        let device = Mock {
            reference: fresh(),
            peer: None,
            expected: fingerprint,
            replies: VecDeque::new(),
            calls: vec![],
        };
        Self {
            dir,
            trust: Trust { binding, ca },
            device,
            original: Original {
                der,
                fingerprint,
                serial,
                start,
                end,
            },
            peer,
        }
    }
    fn bound() -> Self {
        let mut f = Self::new();
        {
            let s = Store::lock(&f.dir, &f.trust).unwrap();
            let plan = s.plan(f.device.reference, &mut f.device).unwrap();
            f.device.peer = Some(f.peer);
            plan.bind(f.peer, &mut f.device).unwrap();
        }
        f
    }
    fn submit(&mut self, replies: &[Reply]) -> Result<Outcome> {
        self.device.replies = replies.iter().copied().collect();
        Store::lock(&self.dir, &self.trust)?.submit(self.original.clone(), &mut self.device)
    }
    fn restart(&mut self, replies: &[Reply]) -> Result<Outcome> {
        self.device.replies = replies.iter().copied().collect();
        Store::lock(&self.dir, &self.trust)?.resume(&mut self.device)
    }
    fn file(&self) -> PathBuf {
        self.dir.join("profile.bin")
    }
}

#[test]
fn normal_restart_has_no_completion_traffic() {
    let mut f = Lab::bound();
    assert_eq!(f.submit(&[Status(204)]), Ok(Outcome::Ready));
    for _ in 0..3 {
        assert_eq!(f.restart(&[]), Ok(Outcome::Ready))
    }
    assert_eq!(f.device.calls, [Post]);
}

#[test]
fn before_certificate_no_adoption_or_registration() {
    let mut f = Lab::new();
    assert_eq!(f.restart(&[]), Ok(Outcome::Register));
    {
        let s = Store::lock(&f.dir, &f.trust).unwrap();
        f.device.peer = Some(f.peer);
        assert!(s.plan(f.device.reference, &mut f.device).is_err());
        f.device.peer = None;
        s.plan(f.device.reference, &mut f.device).unwrap();
    }
    assert_eq!(f.restart(&[]), Ok(Outcome::Register));
    f.device.peer = Some(f.peer);
    assert_eq!(f.restart(&[]), Ok(Outcome::ReviewKey));
    assert_eq!(
        Lab::bound().restart(&[]),
        Ok(Outcome::ReconcileRegistration)
    );
    assert!(f.device.calls.is_empty());
}

#[test]
fn live_post_loss_is_confirmed_before_one_retry() {
    for failure in [Lost, Timeout, Status(503)] {
        let mut f = Lab::bound();
        assert_eq!(f.submit(&[failure, Status(204)]), Ok(Outcome::Ready));
        assert_eq!(f.device.calls, [Post, Get]);
        let mut g = Lab::bound();
        assert_eq!(
            g.submit(&[failure, Status(202), failure, Status(202)]),
            Ok(Outcome::Exhausted)
        );
        assert_eq!(g.device.calls, [Post, Get, Post, Get]);
        for _ in 0..3 {
            assert_eq!(g.restart(&[Status(202)]), Ok(Outcome::Exhausted))
        }
        assert_eq!(g.device.calls, [Post, Get, Post, Get, Get, Get, Get]);
    }
}

#[test]
fn recovery_get_only_until_pending_then_at_most_one_more_post() {
    let mut f = Lab::bound();
    assert_eq!(f.submit(&[Lost, Timeout]), Ok(Outcome::Pending));
    for reply in [Timeout, Status(503), Lost] {
        assert_eq!(f.restart(&[reply]), Ok(Outcome::Pending))
    }
    assert_eq!(
        f.restart(&[Status(202), Lost, Timeout]),
        Ok(Outcome::Pending)
    );
    assert_eq!(f.restart(&[Status(204)]), Ok(Outcome::Ready));
    assert_eq!(f.restart(&[]), Ok(Outcome::Ready));
    assert_eq!(
        f.device.calls,
        [Post, Get, Get, Get, Get, Get, Post, Get, Get]
    );
    assert!(f.submit(&[]).is_err());
}

#[test]
fn denial_never_starts_a_session_or_retries() {
    for responses in [
        vec![Status(403)],
        vec![Lost, Status(403)],
        vec![Lost, Status(202), Status(403)],
    ] {
        let mut f = Lab::bound();
        assert_eq!(f.submit(&responses), Ok(Outcome::Denied));
        for _ in 0..3 {
            assert_eq!(f.restart(&[]), Ok(Outcome::Denied))
        }
        assert_eq!(f.device.calls.len(), responses.len());
    }
    for response in [Status(202), Status(200), Invalid] {
        let mut f = Lab::bound();
        assert!(f.submit(&[response]).is_err());
        assert_eq!(f.device.calls, [Post]);
        assert!(f.restart(&[Invalid]).is_err());
        assert_eq!(f.device.calls, [Post, Get]);
    }
}

#[test]
fn every_save_boundary_stops_before_the_next_request() {
    use Point::*;
    use Stage::*;
    for stage in [Planned, Bound, Stored, Sent, Spent, Confirmed, Refused] {
        for point in [
            BeforeWrite,
            PartialWrite,
            BeforeFlush,
            BeforePublish,
            AfterPublish,
            AfterVerify,
        ] {
            let mut f = Lab::new();
            let fault = |s, p| {
                if s == stage && p == point {
                    Err("interrupted")
                } else {
                    Ok(())
                }
            };
            {
                let mut store = Store::lock(&f.dir, &f.trust).unwrap();
                store.checkpoint = &fault;
                let mut run = || {
                    let plan = store.plan(f.device.reference, &mut f.device)?;
                    f.device.peer = Some(f.peer);
                    plan.bind(f.peer, &mut f.device)?;
                    f.device.replies = match stage {
                        Spent => [Lost, Status(202)].into(),
                        Refused => [Status(403)].into(),
                        _ => [Status(204)].into(),
                    };
                    store.submit(f.original.clone(), &mut f.device)
                };
                assert_eq!(run(), Err("interrupted"), "{stage:?} {point:?}");
            }
            let expected: &[Method] = match stage {
                Spent => &[Post, Get],
                Confirmed | Refused => &[Post],
                _ => &[],
            };
            assert_eq!(f.device.calls, expected, "{stage:?} {point:?}");
            f.device.calls.clear();
            let published = matches!(point, AfterPublish | AfterVerify);
            match stage {
                Planned => assert_eq!(f.restart(&[]), Ok(Outcome::Register)),
                Bound => assert_eq!(
                    f.restart(&[]),
                    Ok(if published {
                        Outcome::ReconcileRegistration
                    } else {
                        Outcome::ReviewKey
                    })
                ),
                Stored if !published => {
                    assert_eq!(f.restart(&[]), Ok(Outcome::ReconcileRegistration))
                }
                Confirmed | Refused if published => assert_eq!(
                    f.restart(&[]),
                    Ok(if stage == Confirmed {
                        Outcome::Ready
                    } else {
                        Outcome::Denied
                    })
                ),
                Confirmed | Refused => {
                    let status = if stage == Confirmed { 204 } else { 403 };
                    assert_eq!(
                        f.restart(&[Status(status)]),
                        Ok(if stage == Confirmed {
                            Outcome::Ready
                        } else {
                            Outcome::Denied
                        })
                    );
                    assert_eq!(f.device.calls, [Get]);
                }
                Spent if published => {
                    for _ in 0..3 {
                        assert_eq!(f.restart(&[Status(202)]), Ok(Outcome::Exhausted))
                    }
                    assert_eq!(f.device.calls, [Get, Get, Get]);
                }
                _ => {
                    assert_eq!(f.restart(&[Status(202), Status(204)]), Ok(Outcome::Ready));
                    for _ in 0..3 {
                        assert_eq!(f.restart(&[]), Ok(Outcome::Ready))
                    }
                    assert_eq!(f.device.calls, [Get, Post]);
                }
            }
        }
    }
}

#[test]
fn changed_trust_key_and_protected_contents_are_refused() {
    let mut f = Lab::bound();
    assert_eq!(f.submit(&[Lost, Lost]), Ok(Outcome::Pending));
    f.device.calls.clear();
    let file = f.file();
    let bytes = fs::read(&file).unwrap();
    let saved = Store::lock(&f.dir, &f.trust)
        .unwrap()
        .read()
        .unwrap()
        .unwrap();
    let encoded = serde_json::to_vec(&saved).unwrap();
    for material in [
        &encoded[..],
        &f.original.der,
        &f.device.reference[..],
        b"\"reference\"" as &[u8],
    ] {
        assert!(!bytes.windows(material.len()).any(|s| s == material));
    }
    for invalid in [
        vec![],
        bytes[..bytes.len() / 2].to_vec(),
        encoded,
        vec![1; 32769],
        {
            let mut changed = bytes.clone();
            let pos = changed.len() / 2;
            changed[pos] ^= 1;
            changed
        },
    ] {
        fs::write(&file, invalid).unwrap();
        assert!(f.restart(&[]).is_err());
    }
    for change in 0..12 {
        let mut p = saved.clone();
        let cert = p.original.as_mut().unwrap();
        match change {
            0 => p.version = 2,
            1 => p.binding.destination = fresh(),
            2 => p.binding.installation = fresh(),
            3 => p.binding.issuer = fresh(),
            4 => p.binding.profile = fresh(),
            5 => p.stage = Stage::Planned,
            6 => cert.end = now() - 1,
            7 => cert.start = now() + 60,
            8 => cert.fingerprint = fresh(),
            9 => {
                cert.der[0] ^= 1;
                cert.fingerprint = sha(&cert.der)
            }
            10 => p.peer = Some(fresh()),
            _ => cert.serial = "01".into(),
        }
        fs::write(&file, store::encode(&p).unwrap()).unwrap();
        assert!(f.restart(&[]).is_err());
    }
    fs::write(&file, bytes).unwrap();
    for key in [None, Some(fresh())] {
        f.device.peer = key;
        assert!(f.restart(&[]).is_err())
    }
    f.device.peer = Some(f.peer);
    f.trust.ca[0] ^= 1;
    assert!(f.restart(&[]).is_err());
    assert!(f.device.calls.is_empty());
}

#[test]
fn stale_files_are_never_promoted() {
    let mut f = Lab::bound();
    let earlier = fs::read(f.file()).unwrap();
    assert_eq!(f.submit(&[Status(204)]), Ok(Outcome::Ready));
    fs::rename(f.file(), f.dir.join("stale.new")).unwrap();
    fs::write(f.dir.join("backup.bin"), earlier).unwrap();
    f.device.calls.clear();
    assert_eq!(f.restart(&[]), Ok(Outcome::Register));
    fs::write(f.file(), b"damaged").unwrap();
    assert!(f.restart(&[]).is_err());
    assert!(f.device.calls.is_empty());
}

#[test]
fn locked_target_prevents_replace_and_post() {
    use std::{cell::RefCell, fs::OpenOptions, os::windows::fs::OpenOptionsExt};
    let mut f = Lab::bound();
    let file = f.file();
    let blocker = RefCell::new(None);
    let fault = |stage, point| {
        if stage == Stage::Sent && point == Point::BeforePublish {
            *blocker.borrow_mut() = Some(
                OpenOptions::new()
                    .read(true)
                    .share_mode(1)
                    .open(&file)
                    .unwrap(),
            );
        }
        Ok(())
    };
    {
        let mut writer = Store::lock(&f.dir, &f.trust).unwrap();
        writer.checkpoint = &fault;
        assert_eq!(
            writer.submit(f.original.clone(), &mut f.device),
            Err("publish profile")
        );
    }
    drop(blocker);
    assert!(f.device.calls.is_empty());
    assert_eq!(f.restart(&[Status(202), Status(204)]), Ok(Outcome::Ready));
    assert_eq!(f.device.calls, [Get, Post]);
}

#[test]
fn duplicate_links_and_weak_permissions_stop_io() {
    let mut f = Lab::bound();
    fs::hard_link(f.file(), f.dir.join("alias")).unwrap();
    assert!(f.restart(&[]).is_err());
    assert!(f.device.calls.is_empty());
    let mut g = Lab::bound();
    fs::hard_link(g.dir.join("writer.lock"), g.dir.join("other")).unwrap();
    assert!(g.restart(&[]).is_err());
    assert!(g.device.calls.is_empty());
    let root = g.dir.parent().unwrap();
    assert!(matches!(
        Store::lock(&root.join("extra-grant"), &g.trust),
        Err("unexpected access list")
    ));
    assert!(matches!(
        Store::lock(&root.join("redirect"), &g.trust),
        Err("redirected directory")
    ));
    assert!(!root.join("extra-grant/writer.lock").exists());
}

#[test]
fn one_writer_and_process_exit_before_last_send() {
    use std::{
        io::Write,
        process::{Command, Stdio},
    };
    const MARK: &str = "DORACK_CHILD_TEST";
    if let Ok(mode) = std::env::var(MARK) {
        let (binding, ca, reference, peer, expected): (Binding, Vec<u8>, Digest, Digest, Digest) =
            serde_json::from_reader(std::io::stdin().lock()).unwrap();
        let trust = Trust { binding, ca };
        let root = std::env::current_dir().unwrap();
        let lock = Store::lock(&root, &trust);
        if mode == "busy" {
            assert!(matches!(lock, Err("profile busy")));
            std::process::exit(31)
        }
        let mut s = lock.unwrap();
        s.checkpoint = &|stage, point| {
            if stage == Stage::Spent && point == Point::AfterVerify {
                // Real process exit releases the lock without running Drop.
                std::process::exit(32)
            }
            Ok(())
        };
        let mut d = Mock {
            reference,
            peer: Some(peer),
            expected,
            replies: [Status(202)].into(),
            calls: vec![],
        };
        let _ = s.resume(&mut d);
        panic!("did not reach the interruption");
    }
    let mut f = Lab::bound();
    assert_eq!(f.submit(&[Lost, Timeout]), Ok(Outcome::Pending));
    let child = |mode: &str| {
        let mut c = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "profile::tests::one_writer_and_process_exit_before_last_send",
                "--quiet",
            ])
            .current_dir(&f.dir)
            .env(MARK, mode)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let fixture = serde_json::to_vec(&(
            &f.trust.binding,
            &f.trust.ca,
            f.device.reference,
            f.peer,
            f.device.expected,
        ))
        .unwrap();
        c.stdin.take().unwrap().write_all(&fixture).unwrap();
        c.wait().unwrap().code()
    };
    let first = Store::lock(&f.dir, &f.trust).unwrap();
    assert_eq!(child("busy"), Some(31));
    drop(first);
    assert_eq!(child("exit"), Some(32));
    for _ in 0..3 {
        assert_eq!(f.restart(&[Status(202)]), Ok(Outcome::Exhausted))
    }
    assert_eq!(f.device.calls, [Post, Get, Get, Get, Get]);
}

#[test]
fn first_publication_never_overwrites_a_competing_file() {
    let mut f = Lab::new();
    let path = f.file();
    let inject = |stage, point| {
        if stage == Stage::Planned && point == Point::BeforePublish {
            fs::write(&path, b"other writer").unwrap();
        }
        Ok(())
    };
    let mut s = Store::lock(&f.dir, &f.trust).unwrap();
    s.checkpoint = &inject;
    assert!(matches!(
        s.plan(f.device.reference, &mut f.device),
        Err("publish profile")
    ));
    assert_eq!(fs::read(&path).unwrap(), b"other writer");
    assert!(s.resume(&mut f.device).is_err());
    assert!(f.device.calls.is_empty());
}

#[test]
fn receipt_must_survive_readback_before_releasing_tools() {
    let mut f = Lab::bound();
    let path = f.file();
    let inject = |stage, point| {
        if stage == Stage::Confirmed && point == Point::AfterPublish {
            fs::write(&path, b"broken").unwrap();
        }
        Ok(())
    };
    let mut s = Store::lock(&f.dir, &f.trust).unwrap();
    s.checkpoint = &inject;
    f.device.replies.push_back(Status(204));
    assert!(s.submit(f.original.clone(), &mut f.device).is_err());
    drop(s);
    assert!(f.restart(&[]).is_err());
    assert_eq!(f.device.calls, [Post]);
}
