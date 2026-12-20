//! Offline recovery decisions. The caller supplies independently trusted
//! installation data, a local public-key lookup and a completion transport.
#[cfg(feature = "windows-recovery")]
pub(crate) mod restart;
mod store;
use crate::{
    certificate::{Expected, check_leaf, hex, now},
    csr::sha,
};
use serde::{Deserialize, Serialize};
pub(crate) use store::Store;

type Result<T> = std::result::Result<T, &'static str>;
type Digest = [u8; 32];

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Binding {
    pub installation: [u8; 16],
    pub profile: [u8; 16],
    pub destination: Digest,
    pub issuer: Digest,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Trust {
    pub binding: Binding,
    pub ca: Vec<u8>,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Original {
    pub der: Vec<u8>,
    pub fingerprint: Digest,
    pub serial: String,
    pub start: i64,
    pub end: i64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
enum Stage {
    Planned,
    Bound,
    Stored,
    Sent,
    Spent,
    Confirmed,
    Refused,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Profile {
    version: u8,
    binding: Binding,
    reference: Digest,
    peer: Option<Digest>,
    original: Option<Original>,
    stage: Stage,
}

impl Profile {
    fn verify(&self, trust: &Trust) -> Result<()> {
        if self.version != 1
            || self.binding != trust.binding
            || self.reference == [0; 32]
            || sha(&trust.ca) != self.binding.issuer
        {
            return Err("untrusted profile");
        }
        match (self.stage, self.peer, &self.original) {
            (Stage::Planned, None, None) => Ok(()),
            (Stage::Bound, Some(peer), None) if peer != [0; 32] => Ok(()),
            (
                Stage::Stored | Stage::Sent | Stage::Spent | Stage::Confirmed | Stage::Refused,
                Some(peer),
                Some(cert),
            ) => {
                let seconds = now();
                if cert.der.is_empty()
                    || cert.der.len() > 2048
                    || cert.start > seconds
                    || seconds >= cert.end
                    || cert.serial.len() != 34
                    || !cert.serial.starts_with("01")
                    || !cert
                        .serial
                        .bytes()
                        .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
                    || sha(&cert.der) != cert.fingerprint
                {
                    return Err("invalid original");
                }
                let expected = Expected {
                    peer: hex(&peer),
                    serial: cert.serial.clone(),
                    start: cert.start,
                    end: cert.end,
                };
                check_leaf(&trust.ca, &cert.der, &expected).ok_or("certificate binding")
            }
            _ => Err("inconsistent stage"),
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Outcome {
    Register,
    ReviewKey,
    ReconcileRegistration,
    Pending,
    Exhausted,
    Denied,
    Ready,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Method {
    Get,
    Post,
}

#[derive(Clone, Copy)]
pub(crate) enum Reply {
    Status(u16),
    Lost,
    Timeout,
    Invalid,
}

pub(crate) trait Device {
    // Return the verified key's SPKI fingerprint. An inaccessible key is an
    // error, distinct from a missing key. Never create or delete on lookup.
    fn lookup(&mut self, reference: &Digest) -> Result<Option<Digest>>;
    fn complete(&mut self, method: Method, original: &Original) -> Reply;
}

// A file containing a plan cannot authorize adoption. This capability
// exists only in the process that published the plan and holds its lock.
pub(crate) struct Creation<'s, 'a> {
    store: &'s Store<'a>,
    plan: Profile,
}

impl Creation<'_, '_> {
    pub(crate) fn bind(self, created: Digest, device: &mut impl Device) -> Result<()> {
        self.store.require_current(&self.plan)?;
        if device.lookup(&self.plan.reference)? != Some(created) {
            return Err("key mismatch");
        }
        self.store.save(
            Some(&self.plan),
            &Profile {
                stage: Stage::Bound,
                peer: Some(created),
                ..self.plan.clone()
            },
        )
    }
}

impl<'a> Store<'a> {
    pub(crate) fn plan(
        &self,
        reference: Digest,
        device: &mut impl Device,
    ) -> Result<Creation<'_, 'a>> {
        if self.read()?.is_some() || device.lookup(&reference)?.is_some() {
            return Err("existing profile or key");
        }
        let plan = Profile {
            version: 1,
            binding: self.trust.binding.clone(),
            reference,
            peer: None,
            original: None,
            stage: Stage::Planned,
        };
        self.save(None, &plan)?;
        Ok(Creation { store: self, plan })
    }

    pub(crate) fn submit(&self, original: Original, device: &mut impl Device) -> Result<Outcome> {
        let prev = self.read()?.ok_or("missing registration")?;
        if prev.stage != Stage::Bound || device.lookup(&prev.reference)? != prev.peer {
            return Err("key mismatch");
        }
        let p = Profile {
            stage: Stage::Stored,
            original: Some(original),
            ..prev.clone()
        };
        self.save(Some(&prev), &p)?;
        self.drive(p, Method::Post, device)
    }

    pub(crate) fn resume(&self, device: &mut impl Device) -> Result<Outcome> {
        let Some(p) = self.read()? else {
            return Ok(Outcome::Register);
        };
        let key = device.lookup(&p.reference)?;
        if p.stage == Stage::Planned {
            return Ok(if key.is_some() {
                Outcome::ReviewKey
            } else {
                Outcome::Register
            });
        }
        if key != p.peer {
            return Err("missing or mismatched key");
        }
        match p.stage {
            Stage::Bound => Ok(Outcome::ReconcileRegistration),
            Stage::Confirmed => Ok(Outcome::Ready),
            Stage::Refused => Ok(Outcome::Denied),
            _ => self.drive(p, Method::Get, device),
        }
    }

    fn advance(&self, p: &mut Profile, stage: Stage) -> Result<()> {
        let previous = p.clone();
        p.stage = stage;
        self.save(Some(&previous), p)
    }

    fn drive(
        &self,
        mut p: Profile,
        mut method: Method,
        device: &mut impl Device,
    ) -> Result<Outcome> {
        // Only submit() starts with a POST. GET 202 consumes the final slot,
        // including when the process died just after storing the original.
        if method == Method::Post {
            self.advance(&mut p, Stage::Sent)?;
        }
        loop {
            self.require_current(&p)?;
            if device.lookup(&p.reference)? != p.peer {
                return Err("key changed");
            }
            let original = p.original.as_ref().ok_or("missing original")?;
            match device.complete(method, original) {
                Reply::Status(204) => {
                    self.advance(&mut p, Stage::Confirmed)?;
                    return Ok(Outcome::Ready);
                }
                Reply::Status(202) if method == Method::Get => {
                    if p.stage == Stage::Spent {
                        return Ok(Outcome::Exhausted);
                    }
                    self.advance(&mut p, Stage::Spent)?;
                    method = Method::Post;
                }
                Reply::Status(403) => {
                    self.advance(&mut p, Stage::Refused)?;
                    return Ok(Outcome::Denied);
                }
                Reply::Status(503) | Reply::Timeout | Reply::Lost => {
                    if method == Method::Get {
                        return Ok(Outcome::Pending);
                    }
                    method = Method::Get;
                }
                Reply::Status(_) | Reply::Invalid => return Err("invalid completion reply"),
            }
        }
    }
}

#[cfg(test)]
mod tests;
