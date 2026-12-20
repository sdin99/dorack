//! One approved leaf, one in-memory key. No file, session or MCP output.
use super::{Client, KeyPair, PublicKeyData, Receipt, Setup, SigningKey, json, sha};
use crate::certificate::{Expected, check_leaf, hex};
use crate::enrollment::Pickup;
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Original {
    der: Vec<u8>,
}

pub(super) async fn receive(setup: &Setup, receipt: &Receipt, key: &KeyPair) -> Option<Vec<u8>> {
    let client = Client::new(setup)?;
    let ticket = receipt.ticket?;
    let mut previous = None;
    for _ in 0..2 {
        let c: Pickup = client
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
        let data = c.transcript(
            &setup.installation,
            &receipt.id,
            setup.issuer.as_deref()?,
            key,
        )?;
        let signature = key.sign(&data).ok()?;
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
