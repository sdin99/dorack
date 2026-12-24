use ring::digest::{SHA256, digest};
use x509_parser::{certification_request::X509CertificationRequest, prelude::FromDer};
use yasna::models::ObjectIdentifier;

pub const MAX_CSR: usize = 4096;

pub fn sha(data: &[u8]) -> [u8; 32] {
    digest(&SHA256, data).as_ref().try_into().unwrap()
}

// Re-encode the one accepted PKCS#10 profile. No optional names, attributes,
// alternate algorithms, non-canonical lengths, trailing fields or extensions.
pub fn verified_spki(input: &[u8]) -> Option<&[u8]> {
    if input.len() > MAX_CSR {
        return None;
    }
    let (tail, req) = X509CertificationRequest::from_der(input).ok()?;
    let spki = &req.certification_request_info.subject_pki;
    let point = &spki.subject_public_key.data;
    if !tail.is_empty() || point.len() != 65 || point[0] != 4 {
        return None;
    }
    let canonical = yasna::construct_der(|writer| {
        writer.write_sequence(|outer| {
            outer.next().write_sequence(|info| {
                info.next().write_u8(0);
                info.next().write_sequence(|_| ());
                info.next().write_sequence(|key| {
                    key.next().write_sequence(|alg| {
                        alg.next()
                            .write_oid(&ObjectIdentifier::from_slice(&[1, 2, 840, 10045, 2, 1]));
                        alg.next()
                            .write_oid(&ObjectIdentifier::from_slice(&[1, 2, 840, 10045, 3, 1, 7]));
                    });
                    key.next().write_bitvec_bytes(point, point.len() * 8);
                });
                info.next()
                    .write_tagged_implicit(yasna::Tag::context(0), |w| w.write_set_of(|_| ()));
            });
            outer.next().write_sequence(|alg| {
                alg.next()
                    .write_oid(&ObjectIdentifier::from_slice(&[1, 2, 840, 10045, 4, 3, 2]));
            });
            let sig = &req.signature_value.data;
            outer.next().write_bitvec_bytes(sig, sig.len() * 8);
        })
    });
    if canonical != input {
        return None;
    }
    req.verify_signature().ok()?;
    Some(spki.raw)
}
