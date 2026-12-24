//! Windows only. Restrict all operations to the platform KSP and fresh lab names.
//! No key enumeration, key import, machine keys, overwrite or software fallback.
use crate::Result;
use crate::csr::sha;
use std::ptr::{null, null_mut};
use windows_sys::Win32::{
    Foundation::{
        CloseHandle, NTE_BAD_KEY_STATE, NTE_BAD_KEYSET, NTE_BAD_TYPE, NTE_NOT_FOUND,
        NTE_NOT_SUPPORTED, NTE_PERM, NTE_SILENT_CONTEXT,
    },
    Security::{Cryptography::*, *},
    System::Threading::{GetCurrentProcess, OpenProcessToken},
};

type Wide = *const u16;
const KEY_FULL: u32 = 0x001f01ff;

fn check(code: i32, op: &'static str) -> Result<()> {
    match code {
        0 => Ok(()),
        NTE_SILENT_CONTEXT => Err("interactive key use required"),
        _ => Err(op),
    }
}

// Unique ownership of NCrypt handles. Opening a key does not confer cleanup
// authority. Only the restart supervisor can reclaim a handed-off test key.
struct Handle(usize);
impl Drop for Handle {
    fn drop(&mut self) {
        if self.0 != 0 {
            unsafe {
                NCryptFreeObject(self.0);
            }
        }
    }
}
impl Handle {
    fn number(&self, property: Wide) -> Result<u32> {
        let mut value = [0; 4];
        let mut len = 0;
        // SAFETY: NCrypt writes at most the declared buffer length. Property
        // names in this module are static nul-terminated Windows constants.
        check(
            unsafe {
                NCryptGetProperty(
                    self.0,
                    property,
                    value.as_mut_ptr(),
                    4,
                    &mut len,
                    NCRYPT_SILENT_FLAG,
                )
            },
            "read key property",
        )?;
        if len != 4 {
            return Err("property length");
        }
        Ok(u32::from_le_bytes(value))
    }
}

pub struct Provider(Handle, &'static str);
pub struct Key(Handle);
pub struct Created(Option<Key>);
impl Created {
    #[cfg(feature = "windows-recovery")]
    pub fn hand_off(mut self) {
        drop(self.0.take());
    }
    pub fn key(&self) -> &Key {
        self.0.as_ref().expect("live owner")
    }
    pub fn delete(&mut self) -> Result<()> {
        let Some(key) = self.0.as_mut() else {
            return Ok(());
        };
        // On success NCryptDeleteKey releases the handle itself.
        check(
            // Platform KSP rejects NCRYPT_SILENT_FLAG on delete. This lab only owns
            // its new, non-interactive test key, never a user-supplied key.
            unsafe { NCryptDeleteKey(key.0.0, 0) },
            "test key cleanup failed",
        )?;
        key.0.0 = 0;
        self.0 = None;
        Ok(())
    }
}
impl Drop for Created {
    fn drop(&mut self) {
        let _ = self.delete();
    }
}

fn name(scope: &str, id: &[u8; 32]) -> Vec<u16> {
    format!("Dorack-Lab-{scope}-{}\0", crate::certificate::hex(id))
        .encode_utf16()
        .collect()
}

// Keep the token buffer in the caller: TOKEN_USER contains a pointer into it.
fn current_user(user: &mut [usize; 64]) -> Result<PSID> {
    let mut token = null_mut();
    let mut length = 0;
    // SAFETY: token is closed after GetTokenInformation, storage is aligned.
    unsafe {
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return Err("query account");
        }
        let ok = GetTokenInformation(
            token,
            TokenUser,
            user.as_mut_ptr().cast(),
            size_of_val(user) as u32,
            &mut length,
        );
        CloseHandle(token);
        if ok == 0 || length < size_of::<TOKEN_USER>() as u32 {
            return Err("query account SID");
        }
        let sid = (*user.as_ptr().cast::<TOKEN_USER>()).User.Sid;
        Ok(sid)
    }
}

// Only the creator calls this on its newly allocated test key. Never modify
// the security descriptor on a key opened by name.
fn restrict_new_key(key: &Key, blocked: &[Sid]) -> Result<()> {
    let mut user = [0usize; 64];
    let sid = current_user(&mut user)?;
    let mut entries = [0usize; 128];
    let acl = entries.as_mut_ptr().cast();
    let mut absolute = SECURITY_DESCRIPTOR::default();
    let desc = std::ptr::from_mut(&mut absolute).cast();
    let mut relative = [0usize; 256];
    let mut len = size_of_val(&relative) as u32;
    // SAFETY: user, ACL and both descriptor buffers live until the property
    // call returns. The self-relative copy contains no process pointers.
    unsafe {
        if InitializeAcl(acl, size_of_val(&entries) as u32, ACL_REVISION) == 0 {
            return Err("initialize key DACL");
        }
        for principal in blocked {
            if AddAccessDeniedAce(
                acl,
                ACL_REVISION,
                KEY_FULL,
                principal.as_ptr().cast_mut().cast(),
            ) == 0
            {
                return Err("deny inherited access");
            }
        }
        if AddAccessAllowedAce(acl, ACL_REVISION, KEY_FULL, sid) == 0
            || InitializeSecurityDescriptor(desc, 1) == 0
            || SetSecurityDescriptorDacl(desc, 1, acl, 0) == 0
            || SetSecurityDescriptorControl(desc, SE_DACL_PROTECTED, SE_DACL_PROTECTED) == 0
            || MakeSelfRelativeSD(desc, relative.as_mut_ptr().cast(), &mut len) == 0
        {
            return Err("create test DACL");
        }
        check(
            NCryptSetProperty(
                key.0.0,
                NCRYPT_SECURITY_DESCR_PROPERTY,
                relative.as_ptr().cast(),
                len,
                DACL_SECURITY_INFORMATION | NCRYPT_PERSIST_FLAG,
            ),
            "set test DACL",
        )
    }
}

#[cfg(feature = "windows-recovery")]
pub fn account() -> Result<[u8; 32]> {
    let mut buffer = [0usize; 64];
    let sid = current_user(&mut buffer)?;
    // The SID is contained in the live token information buffer.
    unsafe {
        Ok(sha(std::slice::from_raw_parts(
            sid.cast(),
            GetLengthSid(sid) as usize,
        )))
    }
}

impl Provider {
    #[cfg(feature = "windows-recovery")]
    pub fn restart() -> Result<Self> {
        let mut provider = Self::open()?;
        provider.1 = "3b2";
        Ok(provider)
    }

    #[cfg(feature = "windows-recovery")]
    pub fn cleanup(&self, proof: crate::profile::restart::Cleanup) -> Result<()> {
        if self.1 != "3b2" {
            return Err("wrong lab");
        }
        let (id, expected) = proof.target();
        let key = self.lookup(&id)?.ok_or("missing cleanup key")?;
        key.policy()?;
        verify_cleanup_point(&key.public()?, expected)?;
        // No retry on an ambiguous failure. Free the handle normally on error.
        let mut handle = key.0;
        check(unsafe { NCryptDeleteKey(handle.0, 0) }, "restart cleanup")?;
        handle.0 = 0;
        Ok(())
    }
    pub fn open() -> Result<Self> {
        let mut h = 0;
        check(
            unsafe { NCryptOpenStorageProvider(&mut h, MS_PLATFORM_CRYPTO_PROVIDER, 0) },
            "platform provider unavailable",
        )?;
        let ksp = Handle(h);
        let kind = ksp.number(NCRYPT_IMPL_TYPE_PROPERTY)?;
        if kind & NCRYPT_IMPL_HARDWARE_FLAG == 0 || kind & NCRYPT_IMPL_SOFTWARE_FLAG != 0 {
            return Err("hardware provider not confirmed");
        }
        check(
            unsafe { NCryptIsAlgSupported(h, NCRYPT_ECDSA_P256_ALGORITHM, 0) },
            "P-256 unsupported",
        )?;
        Ok(Self(ksp, "3a"))
    }

    pub fn lookup(&self, id: &[u8; 32]) -> Result<Option<Key>> {
        let mut h = 0;
        let status = unsafe {
            NCryptOpenKey(
                self.0.0,
                &mut h,
                name(self.1, id).as_ptr(),
                0,
                NCRYPT_SILENT_FLAG,
            )
        };
        if matches!(status, NTE_BAD_KEYSET | NTE_NOT_FOUND) {
            return Ok(None);
        }
        check(status, "open test key")?;
        Ok(Some(Key(Handle(h))))
    }

    pub fn create(&self, id: &[u8; 32]) -> Result<Created> {
        let mut h = 0;
        // Flags 0: current user, no overwrite. No UI policy or PIN is set.
        check(
            unsafe {
                NCryptCreatePersistedKey(
                    self.0.0,
                    &mut h,
                    NCRYPT_ECDSA_P256_ALGORITHM,
                    name(self.1, id).as_ptr(),
                    0,
                    0,
                )
            },
            "create test key",
        )?;
        let key = Key(Handle(h));
        let usage = NCRYPT_ALLOW_SIGNING_FLAG.to_le_bytes();
        check(
            unsafe {
                NCryptSetProperty(
                    h,
                    NCRYPT_KEY_USAGE_PROPERTY,
                    usage.as_ptr(),
                    4,
                    NCRYPT_SILENT_FLAG,
                )
            },
            "set signature-only usage",
        )?;
        restrict_new_key(&key, &[])?;
        check(
            unsafe { NCryptFinalizeKey(h, NCRYPT_SILENT_FLAG) },
            "finalize platform key",
        )?;
        Ok(Created(Some(key)))
    }

    pub fn prepare(&self, owner: &Created, id: &[u8; 32]) -> Result<()> {
        // This provider can replace a requested descriptor with its default
        // at finalization. Apply the owner policy to this new key again.
        let saved = self.lookup(id)?.ok_or("persisted key missing")?;
        if saved.public()? != owner.key().public()? {
            return Err("wrong key after creation");
        }
        let blocked = saved.block_inherited()?;
        drop(saved);
        restrict_new_key(owner.key(), &blocked)?;
        Ok(())
    }
}

#[cfg(feature = "windows-recovery")]
fn verify_cleanup_point(point: &[u8; 65], expected: [u8; 32]) -> Result<()> {
    if sha(point) != expected {
        return Err("cleanup identity");
    }
    Ok(())
}

#[cfg(all(test, feature = "windows-recovery"))]
#[test]
fn reject_a_changed_cleanup_point() {
    let mut point = [4; 65];
    let expected = sha(&point);
    assert!(verify_cleanup_point(&point, expected).is_ok());
    point[1] ^= 1;
    assert!(verify_cleanup_point(&point, expected).is_err());
}

// Aligned copy of a Windows SID, including up to 15 subauthorities.
type Sid = [u32; 17];
enum Principal {
    Owner,
    SystemOrAdmin,
    Other(Sid),
}
struct Rule {
    principal: Principal,
    denied: bool,
    inherited: bool,
    mask: u32,
}

fn validate(rules: &[Rule]) -> Result<()> {
    let mut denied = Vec::new();
    let mut allowed = false;
    let mut saw_grant = false;
    for r in rules {
        if !r.denied {
            saw_grant = true;
        }
        match &r.principal {
            Principal::Owner if !r.denied => {
                if !r.inherited && r.mask == KEY_FULL {
                    allowed = true
                }
            }
            Principal::SystemOrAdmin if !r.denied => {}
            Principal::Other(sid)
                if r.denied && !r.inherited && !saw_grant && r.mask == KEY_FULL =>
            {
                denied.push(*sid)
            }
            Principal::Other(sid)
                if !r.denied && r.inherited && r.mask & !KEY_FULL == 0 && denied.contains(sid) => {}
            _ => return Err("unexpected key trustee"),
        }
    }
    if !allowed {
        return Err("no explicit current-user grant");
    }
    Ok(())
}

impl Key {
    pub fn policy(&self) -> Result<()> {
        if self.0.number(NCRYPT_KEY_TYPE_PROPERTY)? & NCRYPT_MACHINE_KEY_FLAG != 0 {
            return Err("wrong user scope");
        }
        if self.0.number(NCRYPT_LENGTH_PROPERTY)? != 256 {
            return Err("key length");
        }
        if self.0.number(NCRYPT_KEY_USAGE_PROPERTY)? != NCRYPT_ALLOW_SIGNING_FLAG {
            return Err("not signing only");
        }
        if self.0.number(NCRYPT_EXPORT_POLICY_PROPERTY)? != 0 {
            return Err("unexpected export policy");
        }
        validate(&self.rules()?)
    }

    // Examine the KSP-supplied descriptor, never change user permissions.
    fn rules(&self) -> Result<Vec<Rule>> {
        let mut storage = [0usize; 1024];
        let descriptor = storage.as_mut_ptr().cast();
        let mut length = 0;
        check(
            unsafe {
                NCryptGetProperty(
                    self.0.0,
                    NCRYPT_SECURITY_DESCR_PROPERTY,
                    descriptor,
                    size_of_val(&storage) as u32,
                    &mut length,
                    OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION | NCRYPT_SILENT_FLAG,
                )
            },
            "key descriptor unavailable",
        )?;
        let mut user = [0usize; 64];
        let mut owner = null_mut();
        let mut acl = null_mut();
        let (mut present, mut defaulted) = (0, 0);
        // SAFETY: aligned storage lives through the checks. The token and
        // descriptor APIs return pointers into their own validated buffers.
        unsafe {
            if length < 20
                || IsValidSecurityDescriptor(descriptor.cast()) == 0
                || GetSecurityDescriptorOwner(descriptor.cast(), &mut owner, &mut defaulted) == 0
                || owner.is_null()
                || GetSecurityDescriptorDacl(
                    descriptor.cast(),
                    &mut present,
                    &mut acl,
                    &mut defaulted,
                ) == 0
                || present == 0
                || acl.is_null()
                || IsValidAcl(acl) == 0
            {
                return Err("missing owner or DACL");
            }
            let sid = current_user(&mut user)?;
            if EqualSid(owner, sid) == 0 {
                return Err("key owner mismatch");
            }
            let mut rules = Vec::new();
            for index in 0..(*acl).AceCount {
                let mut ptr = null_mut();
                if GetAce(acl, index.into(), &mut ptr) == 0 {
                    return Err("read key ACL");
                }
                let head = &*ptr.cast::<ACE_HEADER>();
                // Standard allow/deny ACEs share the same Mask and SidStart.
                if head.AceType > 1
                    || head.AceSize < 16
                    || head.AceFlags as u32 & INHERIT_ONLY_ACE != 0
                {
                    return Err("unsupported key ACL");
                }
                let trustee = ptr
                    .cast::<u8>()
                    .add(std::mem::offset_of!(ACCESS_ALLOWED_ACE, SidStart))
                    .cast();
                if IsValidSid(trustee) == 0 {
                    return Err("invalid key ACL");
                }
                let mask = (*ptr.cast::<ACCESS_ALLOWED_ACE>()).Mask;
                let principal = if EqualSid(sid, trustee) != 0 {
                    Principal::Owner
                } else if IsWellKnownSid(trustee, WinLocalSystemSid) != 0
                    || IsWellKnownSid(trustee, WinBuiltinAdministratorsSid) != 0
                {
                    Principal::SystemOrAdmin
                } else {
                    let mut copy = [0; 17];
                    if CopySid(size_of_val(&copy) as u32, copy.as_mut_ptr().cast(), trustee) == 0 {
                        return Err("copy key SID");
                    }
                    Principal::Other(copy)
                };
                rules.push(Rule {
                    principal,
                    denied: head.AceType == 1,
                    inherited: head.AceFlags as u32 & INHERITED_ACE != 0,
                    mask,
                });
            }
            Ok(rules)
        }
    }

    // The platform store can append inherited grants even to a protected
    // DACL. Deny those principals on this new key before the first signature.
    fn block_inherited(&self) -> Result<Vec<Sid>> {
        let mut blocked = Vec::new();
        for r in self.rules()? {
            if let Principal::Other(mut sid) = r.principal {
                let mut member = 0;
                if !r.inherited
                    || r.denied
                    || r.mask & !KEY_FULL != 0
                    || unsafe {
                        CheckTokenMembership(null_mut(), sid.as_mut_ptr().cast(), &mut member)
                    } == 0
                    || member != 0
                {
                    return Err("cannot isolate inherited principal");
                }
                if !blocked.contains(&sid) {
                    blocked.push(sid);
                }
            }
        }
        Ok(blocked)
    }

    pub fn public(&self) -> Result<[u8; 65]> {
        let mut blob = [0u8; 72];
        let mut len = 0;
        check(
            unsafe {
                NCryptExportKey(
                    self.0.0,
                    0,
                    BCRYPT_ECCPUBLIC_BLOB,
                    null(),
                    blob.as_mut_ptr(),
                    72,
                    &mut len,
                    NCRYPT_SILENT_FLAG,
                )
            },
            "public key unavailable",
        )?;
        if len != 72
            || blob[..4] != BCRYPT_ECDSA_PUBLIC_P256_MAGIC.to_le_bytes()
            || blob[4..8] != 32u32.to_le_bytes()
        {
            return Err("unexpected public key");
        }
        let mut point = [4; 65];
        point[1..].copy_from_slice(&blob[8..]);
        Ok(point)
    }

    pub fn reject_export(&self) -> Result<()> {
        // Query only. Never allocate a destination for secret bytes.
        for format in [BCRYPT_ECCPRIVATE_BLOB, NCRYPT_PKCS8_PRIVATE_KEY_BLOB] {
            let mut length = 0;
            let status = unsafe {
                NCryptExportKey(
                    self.0.0,
                    0,
                    format,
                    null(),
                    null_mut(),
                    0,
                    &mut length,
                    NCRYPT_SILENT_FLAG,
                )
            };
            if !matches!(
                status,
                NTE_PERM | NTE_BAD_KEY_STATE | NTE_NOT_SUPPORTED | NTE_BAD_TYPE
            ) {
                return Err("private export refusal unconfirmed");
            }
        }
        Ok(())
    }

    pub fn sign(&self, message: &[u8]) -> Result<Vec<u8>> {
        let hash = sha(message);
        let mut buf = [0u8; 64];
        let mut len = 0;
        check(
            unsafe {
                NCryptSignHash(
                    self.0.0,
                    null(),
                    hash.as_ptr(),
                    32,
                    buf.as_mut_ptr(),
                    64,
                    &mut len,
                    NCRYPT_SILENT_FLAG,
                )
            },
            "platform signing failed",
        )?;
        if len != 64 {
            return Err("signature length");
        }
        Ok(yasna::construct_der(|writer| {
            writer.write_sequence(|seq| {
                seq.next().write_bigint_bytes(&buf[..32], true);
                seq.next().write_bigint_bytes(&buf[32..], true);
            })
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn rule(principal: Principal, denied: bool, inherited: bool) -> Rule {
        Rule {
            principal,
            denied,
            inherited,
            mask: KEY_FULL,
        }
    }
    #[test]
    fn exact_deny_must_precede_inherited_grants() {
        let own = || rule(Principal::Owner, false, false);
        let deny = || rule(Principal::Other([1; 17]), true, false);
        let grant = || rule(Principal::Other([1; 17]), false, true);
        assert!(validate(&[own()]).is_ok());
        assert!(validate(&[deny(), own(), grant()]).is_ok());
        assert!(validate(&[own(), grant()]).is_err());
        assert!(validate(&[own(), deny(), grant()]).is_err());
        assert!(validate(&[deny(), own(), rule(Principal::Other([2; 17]), false, true)]).is_err());
        assert!(validate(&[deny(), grant()]).is_err());
        assert!(validate(&[deny(), own(), rule(Principal::Other([1; 17]), false, false)]).is_err());
        assert!(validate(&[Rule { mask: 1, ..deny() }, own(), grant()]).is_err());
    }
    #[test]
    fn no_interactive_retry() {
        assert_eq!(
            check(NTE_SILENT_CONTEXT, "sign"),
            Err("interactive key use required")
        );
    }
}
