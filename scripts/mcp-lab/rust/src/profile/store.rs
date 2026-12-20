//! Windows test profile storage. Only the owner may access the directory.
//! Keep a separate lock handle open across reads, writes and completion calls.
use super::{Profile, Result, Stage, Trust, sha};
use ring::rand::{SecureRandom, SystemRandom};
use std::{
    fs::{File, OpenOptions},
    io::{ErrorKind, Read, Write},
    os::windows::{ffi::OsStrExt, fs::OpenOptionsExt, io::AsRawHandle},
    path::{Component, Path, PathBuf, Prefix},
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, LocalFree},
    Security::{
        Authorization::{GetSecurityInfo, SE_FILE_OBJECT},
        Cryptography::*,
        *,
    },
    Storage::FileSystem::*,
    System::Threading::{GetCurrentProcess, OpenProcessToken},
};

const LIMIT: usize = 32 * 1024;
const ACTIVE: &str = "profile.bin";
const LOCK: &str = "writer.lock";

struct Allocation(*mut std::ffi::c_void);
impl Drop for Allocation {
    fn drop(&mut self) {
        // SAFETY: DPAPI and GetSecurityInfo return LocalAlloc buffers.
        unsafe {
            LocalFree(self.0);
        }
    }
}

fn dpapi(input: &[u8], seal: bool) -> Result<Vec<u8>> {
    if input.is_empty() || input.len() > LIMIT {
        return Err("profile size");
    }
    let data = CRYPT_INTEGER_BLOB {
        cbData: input.len() as u32,
        pbData: input.as_ptr().cast_mut(),
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    // SAFETY: input lives through the synchronous call. No prompts,
    // machine-wide scope or user-controlled descriptor are requested.
    let success = unsafe {
        if seal {
            CryptProtectData(
                &data,
                null(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &data,
                null_mut(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        }
    };
    if success == 0 || output.pbData.is_null() {
        return Err("profile protection");
    }
    let _allocation = Allocation(output.pbData.cast());
    if output.cbData == 0 || output.cbData as usize > LIMIT {
        return Err("protected size");
    }
    // SAFETY: copy only the returned byte count before freeing the buffer.
    Ok(unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) }.to_vec())
}

pub(super) fn encode(profile: &Profile) -> Result<Vec<u8>> {
    let mut body = serde_json::to_vec(profile).map_err(|_| "profile encoding")?;
    // Format and corruption check inside DPAPI. This is not a rollback counter.
    body.extend_from_slice(&sha(&body));
    dpapi(&body, true)
}

fn decode(bytes: &[u8], trust: &Trust) -> Result<Profile> {
    let clear = dpapi(bytes, false)?;
    let (body, checksum) = clear.split_at(clear.len().checked_sub(32).ok_or("short profile")?);
    if sha(body) != checksum {
        return Err("profile checksum");
    }
    let profile: Profile = serde_json::from_slice(body).map_err(|_| "profile syntax")?;
    if serde_json::to_vec(&profile).map_err(|_| "profile encoding")? != body {
        return Err("profile format");
    }
    profile.verify(trust)?;
    Ok(profile)
}

// This lab provisions a dedicated directory with one full-control ACE for
// the current user. Use handle-based checks also on the lock and staged file.
fn private(file: &File, directory: bool) -> Result<()> {
    let h = file.as_raw_handle();
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    let (mut owner, mut acl, mut sd) = (null_mut(), null_mut(), null_mut());
    let mut token = null_mut();
    let mut user = [0usize; 64];
    let mut len = 0;
    // SAFETY: owner and ACL refer to the descriptor until LocalFree. The
    // aligned token buffer remains live throughout both SID comparisons.
    unsafe {
        if GetFileType(h) != FILE_TYPE_DISK
            || GetFileInformationByHandle(h, &mut info) == 0
            || info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
            || (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0) != directory
            || (!directory && info.nNumberOfLinks != 1)
        {
            return Err("unsafe profile path");
        }
        if GetSecurityInfo(
            h,
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
            &mut owner,
            null_mut(),
            &mut acl,
            null_mut(),
            &mut sd,
        ) != 0
        {
            return Err("profile permissions");
        }
        let _allocation = Allocation(sd);
        if owner.is_null() || acl.is_null() || IsValidAcl(acl) == 0 || (*acl).AceCount != 1 {
            return Err("unexpected access list");
        }
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return Err("account");
        }
        let ok = GetTokenInformation(
            token,
            TokenUser,
            user.as_mut_ptr().cast(),
            size_of_val(&user) as u32,
            &mut len,
        );
        CloseHandle(token);
        if ok == 0 || len < size_of::<TOKEN_USER>() as u32 {
            return Err("account SID");
        }
        let sid = (*user.as_ptr().cast::<TOKEN_USER>()).User.Sid;
        let mut ace = null_mut();
        if EqualSid(sid, owner) == 0 || GetAce(acl, 0, &mut ace) == 0 {
            return Err("profile owner");
        }
        let header = &*ace.cast::<ACE_HEADER>();
        if header.AceType != 0
            || header.AceSize < 16
            || header.AceFlags as u32 & INHERIT_ONLY_ACE != 0
        {
            return Err("unexpected access rule");
        }
        let entry = ace.cast::<ACCESS_ALLOWED_ACE>();
        let trustee = std::ptr::addr_of_mut!((*entry).SidStart).cast();
        if (*entry).Mask != FILE_ALL_ACCESS
            || IsValidSid(trustee) == 0
            || EqualSid(sid, trustee) == 0
        {
            return Err("unexpected access grant");
        }
    }
    Ok(())
}

fn wide(path: &Path) -> Vec<u16> {
    path.as_os_str().encode_wide().chain(Some(0)).collect()
}

fn checked_directory(path: &Path) -> Result<File> {
    let mut parts = path.components();
    let Some(Component::Prefix(prefix)) = parts.next() else {
        return Err("absolute path required");
    };
    if !matches!(prefix.kind(), Prefix::Disk(_)) || parts.next() != Some(Component::RootDir) {
        return Err("local path required");
    }
    let mut current = path.ancestors().last().ok_or("missing drive")?.to_owned();
    // SAFETY: current is a nul-terminated drive root. DRIVE_FIXED = 3.
    if unsafe { GetDriveTypeW(wide(&current).as_ptr()) } != 3 {
        return Err("local disk required");
    }
    for part in parts {
        let Component::Normal(name) = part else {
            return Err("path traversal");
        };
        current.push(name);
        let info = current.symlink_metadata().map_err(|_| "directory path")?;
        use std::os::windows::fs::MetadataExt;
        if !info.is_dir() || info.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err("redirected directory");
        }
    }
    let dir = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .map_err(|_| "profile directory")?;
    private(&dir, true)?;
    Ok(dir)
}

fn open() -> OpenOptions {
    let mut options = OpenOptions::new();
    options
        .read(true)
        .share_mode(0)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    options
}

// Separate owner-only directory outside the temporary build and profile.
// Only compare with a live supervisor's record. Never load a deletion target
// from a previous run or from the active profile.
#[cfg(feature = "windows-recovery")]
pub(super) struct Receipt {
    dir: File,
    path: PathBuf,
}

#[cfg(feature = "windows-recovery")]
impl Receipt {
    pub(super) fn new(root: &Path) -> Result<Self> {
        Ok(Self {
            dir: checked_directory(root)?,
            path: root.join("creation.bin"),
        })
    }
    pub(super) fn save(&self, expected: &[u8]) -> Result<()> {
        let data = dpapi(expected, true)?;
        let mut file = open()
            .write(true)
            .create_new(true)
            .open(&self.path)
            .map_err(|_| "receipt exists")?;
        private(&file, false)?;
        file.write_all(&data)
            .and_then(|_| file.sync_all())
            .map_err(|_| "receipt write")?;
        drop(file);
        self.check(expected)
    }
    pub(super) fn check(&self, expected: &[u8]) -> Result<()> {
        private(&self.dir, true)?;
        let file = open().open(&self.path).map_err(|_| "receipt missing")?;
        private(&file, false)?;
        let mut data = Vec::new();
        file.take(LIMIT as u64 + 1)
            .read_to_end(&mut data)
            .map_err(|_| "receipt read")?;
        if dpapi(&data, false)? != expected {
            return Err("receipt mismatch");
        }
        Ok(())
    }
    pub(super) fn finish(&self) -> Result<()> {
        std::fs::remove_file(&self.path).map_err(|_| "receipt retained")
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum Point {
    BeforeWrite,
    PartialWrite,
    BeforeFlush,
    BeforePublish,
    AfterPublish,
    AfterVerify,
}

pub(crate) struct Store<'a> {
    pub(super) trust: &'a Trust,
    root: PathBuf,
    directory: File,
    lock: File,
    // Only the offline test harness supplies a fault callback.
    pub(super) checkpoint: &'a dyn Fn(Stage, Point) -> Result<()>,
}

impl<'a> Store<'a> {
    pub(crate) fn lock(root: &Path, trust: &'a Trust) -> Result<Self> {
        let directory = checked_directory(root)?;
        let lock = open()
            .write(true)
            .create(true)
            .open(root.join(LOCK))
            .map_err(|_| "profile busy")?;
        private(&lock, false)?;
        Ok(Self {
            root: root.to_owned(),
            directory,
            lock,
            trust,
            checkpoint: &|_, _| Ok(()),
        })
    }

    fn protected_bytes(path: &Path) -> Result<Option<Vec<u8>>> {
        let file = match open().open(path) {
            Ok(file) => file,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err("profile open"),
        };
        private(&file, false)?;
        let mut data = Vec::new();
        file.take((LIMIT + 1) as u64)
            .read_to_end(&mut data)
            .map_err(|_| "profile read")?;
        Ok(Some(data))
    }

    fn load(&self, path: &Path) -> Result<Option<Profile>> {
        private(&self.directory, true)?;
        private(&self.lock, false)?;
        Self::protected_bytes(path)?
            .map(|data| decode(&data, self.trust))
            .transpose()
    }

    // A rollback control only. Keep the exact sealed file in this process.
    #[cfg(feature = "windows-live")]
    pub(super) fn snapshot_sent(root: &Path, trust: &Trust) -> Result<Vec<u8>> {
        let data = Self::protected_bytes(&root.join(ACTIVE))?.ok_or("snapshot missing")?;
        if decode(&data, trust)?.stage != Stage::Sent {
            return Err("snapshot stage");
        }
        Ok(data)
    }

    #[cfg(feature = "windows-live")]
    pub(super) fn restore_fixture(&self, data: &[u8]) -> Result<()> {
        let mut current = self.read()?.ok_or("missing active file")?;
        if current.stage != Stage::Confirmed {
            return Err("not confirmed");
        }
        current.stage = Stage::Sent;
        if decode(data, self.trust)? != current {
            return Err("unrelated snapshot");
        }
        let mut file = open()
            .write(true)
            .open(self.root.join(ACTIVE))
            .map_err(|_| "restore open")?;
        private(&file, false)?;
        file.set_len(0)
            .and_then(|_| file.write_all(data))
            .and_then(|_| file.sync_all())
            .map_err(|_| "restore write")?;
        drop(file);
        self.require_current(&current)
    }

    pub(super) fn read(&self) -> Result<Option<Profile>> {
        self.load(&self.root.join(ACTIVE))
    }

    #[cfg(feature = "windows-recovery")]
    pub(super) fn damage_fixture(&self) -> Result<()> {
        let file = open()
            .write(true)
            .open(self.root.join(ACTIVE))
            .map_err(|_| "fixture open")?;
        private(&file, false)?;
        file.set_len(1)
            .and_then(|_| file.sync_all())
            .map_err(|_| "fixture damage")
    }

    pub(super) fn require_current(&self, p: &Profile) -> Result<()> {
        if self.read()?.as_ref() != Some(p) {
            return Err("profile changed");
        }
        Ok(())
    }

    pub(super) fn save(&self, old: Option<&Profile>, next: &Profile) -> Result<()> {
        next.verify(self.trust)?;
        let check = |point| (self.checkpoint)(next.stage, point);
        let data = encode(next)?;
        if self.read()?.as_ref() != old {
            return Err("stale writer");
        }
        check(Point::BeforeWrite)?;
        let mut id = [0; 16];
        SystemRandom::new()
            .fill(&mut id)
            .map_err(|_| "temporary name")?;
        let temp = self
            .root
            .join(format!("{}.new", crate::certificate::hex(&id)));
        let active = self.root.join(ACTIVE);
        // Only the fixed active file is authoritative. Leftover .new files
        // from interrupted writers are never interpreted as a commit.
        {
            let mut f = open()
                .write(true)
                .create_new(true)
                .open(&temp)
                .map_err(|_| "create temporary")?;
            private(&f, false)?;
            let (first, second) = data.split_at(data.len() / 2);
            f.write_all(first).map_err(|_| "write temporary")?;
            check(Point::PartialWrite)?;
            f.write_all(second).map_err(|_| "write temporary")?;
            check(Point::BeforeFlush)?;
            f.sync_all().map_err(|_| "flush temporary")?;
        }
        if self.load(&temp)?.as_ref() != Some(next) || self.read()?.as_ref() != old {
            return Err("staged mismatch");
        }
        check(Point::BeforePublish)?;
        let (from, to) = (wide(&temp), wide(&active));
        // SAFETY: both local paths are owned and nul-terminated. First
        // publication refuses overwrites. Never suppress ACL merge errors.
        let ok = unsafe {
            if old.is_none() {
                MoveFileExW(from.as_ptr(), to.as_ptr(), MOVEFILE_WRITE_THROUGH)
            } else {
                ReplaceFileW(to.as_ptr(), from.as_ptr(), null(), 0, null(), null())
            }
        };
        if ok == 0 {
            return Err("publish profile");
        }
        check(Point::AfterPublish)?;
        self.require_current(next)?;
        check(Point::AfterVerify)
    }
}
