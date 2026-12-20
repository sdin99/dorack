//! One approved leaf, one in-memory key. No file, session or MCP output.
use super::{Client, KeyPair, PublicKeyData, Receipt, Setup, SigningKey, Uuid, json, sha};
use crate::certificate::{Expected, check_leaf, hex, now};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Challenge {
    installation: String,
    id: String,
    peer: [u8; 32],
    issuer: [u8; 32],
    leaf: [u8; 32],
    nonce: [u8; 32],
    deadline: i64,
    start: i64,
    end: i64,
    serial: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Original {
    der: Vec<u8>,
}

impl Challenge {
    fn transcript(&self, setup: &Setup, receipt: &Receipt, key: &KeyPair) -> Option<Vec<u8>> {
        let seconds = now();
        if self.id != receipt.id
            || self.installation != setup.installation
            || self.peer != sha(&key.subject_public_key_info())
            || self.issuer != sha(setup.issuer.as_deref()?)
            || self.start > seconds
            || self.end <= seconds
            || self.deadline <= seconds * 1000
            || self.deadline > (seconds + 61) * 1000
            || self.deadline > self.end.checked_mul(1000)?
            || self.serial.len() != 34
            || !self.serial.starts_with("01")
            || !self
                .serial
                .bytes()
                .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
        {
            return None;
        }
        let mut data = b"dorack/pickup/v1".to_vec();
        for field in [&self.installation, &self.id] {
            let uuid = Uuid::parse_str(field).ok()?;
            if uuid.to_string() != *field {
                return None;
            }
            data.extend_from_slice(uuid.as_bytes());
        }
        for hash in [self.peer, self.issuer, self.leaf, self.nonce] {
            data.extend_from_slice(&hash);
        }
        for n in [self.deadline, self.start, self.end] {
            data.extend_from_slice(&n.to_be_bytes());
        }
        data.extend_from_slice(self.serial.as_bytes());
        Some(data)
    }
}

pub(super) async fn receive(setup: &Setup, receipt: &Receipt, key: &KeyPair) -> Option<Vec<u8>> {
    let client = Client::new(setup)?;
    let ticket = receipt.ticket?;
    let mut previous = None;
    for _ in 0..2 {
        let c: Challenge = client
            .post(
                "/pickup/challenge",
                json!({
                    "installation":setup.installation, "id":receipt.id, "ticket":ticket
                }),
            )
            .await?;
        if let Some((nonce, leaf)) = previous {
            if nonce == c.nonce || leaf != c.leaf {
                return None;
            }
        }
        let signature = key.sign(&c.transcript(setup, receipt, key)?).ok()?;
        let result = client.request::<Original>("/pickup/collect", json!({
            "installation":setup.installation,"id":receipt.id,"nonce":c.nonce,"signature":signature
        }), 9000).await?;
        let Ok(original) = result else {
            previous = Some((c.nonce, c.leaf));
            continue;
        };
        if original.der.len() > 2048 || sha(&original.der) != c.leaf {
            return None;
        }
        let expected = Expected {
            peer: hex(&sha(&key.subject_public_key_info())),
            serial: c.serial,
            start: c.start,
            end: c.end,
        };
        check_leaf(setup.issuer.as_deref()?, &original.der, &expected)?;
        return Some(original.der);
    }
    None
}
