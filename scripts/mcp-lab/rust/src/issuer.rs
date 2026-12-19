//! Only runs in the disposable, network-disabled signer container.
mod certificate;
mod csr;
mod recovery;
use certificate::{Expected, check_leaf, check_root, hex, leaf, now, root};
use csr::{sha, verified_spki};
use rcgen::{
    CertificateParams, Issuer, KeyPair, PKCS_ECDSA_P256_SHA256, PublicKeyData, SubjectPublicKeyInfo,
};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::time::sleep;
use tokio_postgres::{Client, Config, NoTls, Row};

struct Authority {
    key: KeyPair,
    params: CertificateParams,
    der: Vec<u8>,
    fingerprint: String,
}
impl Authority {
    fn create() -> Option<Self> {
        let key = KeyPair::generate_for(&PKCS_ECDSA_P256_SHA256).ok()?;
        let params = root(now() - 5, now() + 86400)?;
        let der = params.self_signed(&key).ok()?.der().to_vec();
        if check_root(&der)?.public_key().raw != key.subject_public_key_info() {
            return None;
        }
        Some(Self {
            key,
            params,
            fingerprint: hex(&sha(&der)),
            der,
        })
    }

    fn issue(&self, job: &Job) -> Option<Vec<u8>> {
        let fields: Vec<_> = job.payload.split('|').collect();
        if fields.len() != 13
            || fields[0] != "dorack/issue/v1"
            || fields[6] != "1"
            || fields[7] != "1"
            || fields[8] != self.fingerprint
            || fields[4] != hex(&sha(&job.csr))
            || fields[12].parse::<i64>().ok()? != job.end.checked_mul(1000)?
            || fields[11].parse::<i64>().ok()? < job.cutoff
            || hex(&sha(job.payload.as_bytes())) != job.digest
        {
            return None;
        }
        let spki = verified_spki(&job.csr)?;
        let expected = Expected {
            peer: hex(&sha(spki)),
            serial: job.serial.clone(),
            start: job.start,
            end: job.end,
        };
        let ca = check_root(&self.der)?;
        if expected.peer != fields[5]
            || ca.public_key().raw != self.key.subject_public_key_info()
            || job.start < ca.validity().not_before.timestamp()
            || job.start > now()
            || job.end > ca.validity().not_after.timestamp()
            || job.end <= now()
        {
            return None;
        }
        let subject = SubjectPublicKeyInfo::from_der(spki).ok()?;
        let params = leaf(job.start, job.end, &job.serial)?;
        let issuer = Issuer::from_params(&self.params, &self.key);
        if SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .ok()?
            .as_millis()
            >= u128::try_from(job.cutoff).ok()?
        {
            return None;
        }
        // Count actual device signing attempts separately from committed rows.
        println!("event: signing device certificate");
        let cert = params.signed_by(&subject, &issuer).ok()?;
        check_leaf(&self.der, cert.der(), &expected)?;
        Some(cert.der().to_vec())
    }
}
struct Job {
    payload: String,
    csr: Vec<u8>,
    digest: String,
    serial: String,
    start: i64,
    end: i64,
    cutoff: i64,
}
impl From<Row> for Job {
    fn from(r: Row) -> Self {
        Self {
            payload: r.get(0),
            csr: r.get(1),
            digest: r.get(2),
            serial: r.get(3),
            start: r.get(4),
            end: r.get(5),
            cutoff: r.get(6),
        }
    }
}
async fn connect(user: &str) -> Option<Client> {
    let (db, io) = Config::new()
        .user(user)
        .dbname("summary_c1_test")
        .host_path("/var/run/postgresql")
        .connect(NoTls)
        .await
        .ok()?;
    tokio::spawn(async move {
        let _ = io.await;
    });
    Some(db)
}
async fn record(db: &Client, job: &Job, der: &[u8]) -> Result<Row, tokio_postgres::Error> {
    let id = job
        .payload
        .split('|')
        .nth(2)
        .expect("validated issuer payload");
    db.query_one(
        "SELECT signing.record($1::text::uuid,$2,$3)",
        &[&id, &job.digest, &der],
    )
    .await
}
async fn run() -> Option<()> {
    let deadline = Instant::now() + Duration::from_secs(75);
    let db = loop {
        if let Some(c) = connect("mcp_signer").await {
            break c;
        }
        if Instant::now() > deadline {
            return None;
        }
        sleep(Duration::from_millis(200)).await;
    };
    if connect("lab").await.is_some() || connect("registration_app").await.is_some() {
        return None;
    }
    let isolated: bool = db
        .query_one(
            "SELECT current_user = 'mcp_signer' AND inet_client_addr() IS NULL",
            &[],
        )
        .await
        .ok()?
        .get(0);
    if !isolated {
        return None;
    }
    for query in [
        "SET ROLE lab",
        "SELECT * FROM auth.sessions",
        "SELECT * FROM inventory.nodes",
        "SELECT * FROM enrollment.reviews",
        "SELECT * FROM signing.queue",
        "INSERT INTO signing.results DEFAULT VALUES",
        "UPDATE enrollment.jobs SET leaf = NULL WHERE false",
        "CREATE TABLE public.forbidden(x int)",
    ] {
        let err = db.batch_execute(query).await.err()?;
        if err.code()?.code() != "42501" {
            return None;
        }
    }
    let ca = Authority::create()?;
    db.query_one("SELECT signing.publish($1)", &[&ca.der])
        .await
        .ok()?;
    println!("ok: issuer peer restrictions and isolated CA");
    if std::env::args().nth(1).as_deref() == Some("recovery") {
        return recovery::run(db, ca).await;
    }
    loop {
        if let Some(r) = db
            .query_opt("SELECT * FROM signing.take()", &[])
            .await
            .ok()?
        {
            let job = Job::from(r);
            if let Some(der) = ca.issue(&job) {
                record(&db, &job, &der).await.ok()?;
                println!("ok: recorded device certificate");
            }
        } else {
            sleep(Duration::from_millis(50)).await;
        }
    }
}
#[tokio::main(flavor = "current_thread")]
async fn main() -> std::process::ExitCode {
    std::panic::set_hook(Box::new(|_| {}));
    if run().await.is_some() {
        println!("ok: recovery issuer closed");
        return std::process::ExitCode::SUCCESS;
    }
    eprintln!("issuer stopped");
    std::process::ExitCode::FAILURE
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reject_stale_or_substituted_inputs() {
        let mut ca = Authority::create().unwrap();
        let device = KeyPair::generate_for(&PKCS_ECDSA_P256_SHA256).unwrap();
        let mut params = CertificateParams::default();
        params.distinguished_name = rcgen::DistinguishedName::new();
        let csr = params.serialize_request(&device).unwrap().der().to_vec();
        let start = now();
        let cutoff = (start + 30) * 1000;
        let end = start + 300;
        let peer = hex(&sha(&device.subject_public_key_info()));
        let payload = format!(
            "dorack/issue/v1|site|job|scope|{}|{}|1|1|{}|0|0|{}|{}",
            hex(&sha(&csr)),
            peer,
            ca.fingerprint,
            cutoff,
            end * 1000
        );
        let mut job = Job {
            digest: hex(&sha(payload.as_bytes())),
            payload,
            csr,
            serial: "0111223344556677889911223344556677".into(),
            start,
            end,
            cutoff,
        };
        assert!(ca.issue(&job).is_some());
        let other = Authority::create().unwrap();
        assert!(other.issue(&job).is_none());
        job.end += 1;
        assert!(ca.issue(&job).is_none());
        job.end -= 1;
        job.cutoff = start * 1000;
        assert!(ca.issue(&job).is_none());
        job.cutoff = cutoff;
        job.csr[0] ^= 1;
        assert!(ca.issue(&job).is_none());
        job.csr[0] ^= 1;
        let original = job.payload.clone();
        job.payload = original.replace(&peer, &hex(&sha(b"other")));
        job.digest = hex(&sha(job.payload.as_bytes()));
        assert!(ca.issue(&job).is_none());
        job.payload = original;
        job.digest = hex(&sha(job.payload.as_bytes()));
        ca.key = other.key;
        assert!(ca.issue(&job).is_none());
    }

    #[test]
    fn reject_even_valid_signatures_outside_policy() {
        let ca = Authority::create().unwrap();
        let key = KeyPair::generate_for(&PKCS_ECDSA_P256_SHA256).unwrap();
        let issuer = Issuer::from_params(&ca.params, &ca.key);
        let start = now();
        let end = start + 300;
        let serial = "0111223344556677889911223344556677";
        let e = Expected {
            peer: hex(&sha(&key.subject_public_key_info())),
            serial: serial.into(),
            start,
            end,
        };
        let params = leaf(start, end, serial).unwrap();
        let signed = |p: &CertificateParams| p.signed_by(&key, &issuer).unwrap().der().to_vec();
        let mut good = signed(&params);
        assert!(check_leaf(&ca.der, &good, &e).is_some());
        let wrong = Authority::create().unwrap();
        assert!(check_leaf(&wrong.der, &good, &e).is_none());
        assert!(check_root(&good).is_none());
        good.push(0);
        assert!(check_leaf(&ca.der, &good, &e).is_none());
        for change in 0..9 {
            let mut bad = params.clone();
            match change {
                0 => bad
                    .extended_key_usages
                    .push(rcgen::ExtendedKeyUsagePurpose::ServerAuth),
                1 => bad.is_ca = rcgen::IsCa::Ca(rcgen::BasicConstraints::Unconstrained),
                2 => bad.key_usages.push(rcgen::KeyUsagePurpose::KeyCertSign),
                3 => bad.not_after += time::Duration::seconds(1),
                4 => bad.serial_number = Some(3u64.into()),
                5 => {
                    bad.subject_alt_names =
                        CertificateParams::new(vec!["device.example.com".into()])
                            .unwrap()
                            .subject_alt_names
                }
                6 => bad
                    .custom_extensions
                    .push(rcgen::CustomExtension::from_oid_content(
                        &[2, 5, 29, 19],
                        vec![48, 0],
                    )),
                7 => bad.extended_key_usages.clear(),
                _ => bad.not_before += time::Duration::seconds(20),
            };
            assert!(check_leaf(&ca.der, &signed(&bad), &e).is_none());
        }
        let mut bad_ca = ca.params.clone();
        bad_ca.key_usages = vec![rcgen::KeyUsagePurpose::DigitalSignature];
        assert!(check_root(bad_ca.self_signed(&ca.key).unwrap().der()).is_none());
    }
}
