//! Windows key lab. Only windows-live uses the disposable Docker relay.
#[cfg(windows)]
mod certificate;
#[cfg(all(windows, feature = "windows-live"))]
mod channel;
#[cfg(windows)]
mod cng;
#[cfg(all(windows, feature = "windows-live"))]
mod completion;
#[cfg(windows)]
mod csr;
#[cfg(windows)]
mod device_tls;
#[cfg(windows)]
mod enrollment;
#[cfg(windows)]
mod key_checks;
#[cfg(all(windows, feature = "windows-live"))]
mod pickup;
#[cfg(all(windows, feature = "windows-recovery"))]
mod profile;
#[cfg(all(windows, feature = "windows-live"))]
mod transport;
#[cfg(all(windows, feature = "windows-live"))]
mod wire;
#[cfg(all(windows, feature = "windows-live"))]
use transport::Backend;
#[cfg(all(windows, feature = "windows-live"))]
mod rpc;

type Result<T> = std::result::Result<T, &'static str>;

#[cfg(windows)]
fn fresh() -> Result<[u8; 32]> {
    use ring::rand::{SecureRandom, SystemRandom};
    let mut id = [0; 32];
    SystemRandom::new()
        .fill(&mut id)
        .map_err(|_| "randomness unavailable")?;
    Ok(id)
}

#[cfg(windows)]
fn exercise(provider: &cng::Provider, id: &[u8; 32], expected: &[u8; 65]) -> Result<()> {
    let key = provider.lookup(id)?.ok_or("missing test key")?;
    key.policy()?;
    if key.public()? != *expected {
        return Err("profile mismatch");
    }
    key.reject_export()?;
    key_checks::exercise(key, *expected)
}

#[cfg(windows)]
fn child(id: &[u8; 32], point: &[u8; 65]) -> Result<()> {
    use std::{
        io::Write,
        process::{Command, Stdio},
        time::{Duration, Instant},
    };
    let mut child = Command::new(std::env::current_exe().map_err(|_| "executable")?)
        .arg("--reopen")
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| "start second process")?;
    let sent = child
        .stdin
        .take()
        .is_some_and(|mut s| s.write_all(id).and_then(|_| s.write_all(point)).is_ok());
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if sent && start.elapsed() < Duration::from_secs(30) => {
                std::thread::sleep(Duration::from_millis(20))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("second process failed or timed out");
            }
        }
    }
    let out = child
        .wait_with_output()
        .map_err(|_| "second process output")?;
    if !out.status.success() || !out.stdout.is_empty() || !out.stderr.is_empty() {
        return Err("second process verification");
    }
    Ok(())
}

#[cfg(windows)]
fn run() -> Result<()> {
    use std::io::Read;
    if std::env::args_os().len() != 2 {
        return Err("select --probe or --exercise");
    }
    #[cfg(feature = "windows-live")]
    if let Some(mode @ ("--live" | "--check-bridge")) = std::env::args().nth(1).as_deref() {
        return profile::restart::integrate(mode == "--live");
    }
    #[cfg(feature = "windows-recovery")]
    if let Some(mode @ ("--restart" | "--register-child" | "--resume-child" | "--check-mcp")) =
        std::env::args().nth(1).as_deref()
    {
        return profile::restart::run(mode);
    }
    let provider = cng::Provider::open()?;
    match std::env::args_os()
        .nth(1)
        .as_deref()
        .and_then(|a| a.to_str())
    {
        Some("--probe") => {
            println!("ok: platform KSP reports hardware and ECDSA P-256 support");
            Ok(())
        }
        Some("--reopen") => {
            let mut pipe = std::io::stdin().lock();
            let (mut id, mut point) = ([0; 32], [0; 65]);
            pipe.read_exact(&mut id)
                .and_then(|_| pipe.read_exact(&mut point))
                .map_err(|_| "profile")?;
            if pipe.read(&mut [0]).ok() != Some(0) || point[0] != 4 {
                return Err("invalid profile");
            }
            exercise(&provider, &id, &point)
        }
        Some("--cleanup-check") => {
            let id = fresh()?;
            if provider.lookup(&id)?.is_some() {
                return Err("name collision");
            }
            // Exercise unwinding via an ordinary error after finalization.
            let failure: Result<()> = (|| {
                let _owner = provider.create(&id)?;
                Err("injected")
            })();
            if provider.lookup(&id)?.is_some() {
                return Err("error-path cleanup failed");
            }
            if failure != Err("injected") {
                return failure;
            }
            println!("ok: injected failure cleaned up, reopening refused");
            Ok(())
        }
        Some("--exercise") => {
            let id = fresh()?;
            if provider.lookup(&id)?.is_some() {
                return Err("name collision");
            }
            let mut owner = provider.create(&id)?;
            println!("ok: created one disposable platform key");
            let tests = (|| {
                provider.prepare(&owner, &id)?;
                let point = owner.key().public()?;
                // The original creation handle can report length zero. Check
                // the persisted properties on a freshly opened handle.
                let persisted = provider.lookup(&id)?.ok_or("missing persisted test key")?;
                persisted.policy()?;
                if persisted.public()? != point {
                    return Err("changed persisted key");
                }
                persisted.reject_export()?;
                drop(persisted);
                println!(
                    "ok: current user, DACL, signing only, no export, two private formats refused"
                );
                let mut wrong = point;
                wrong[1] ^= 1;
                if exercise(&provider, &id, &wrong) != Err("profile mismatch")
                    || exercise(&provider, &fresh()?, &point) != Err("missing test key")
                {
                    return Err("invalid profile accepted");
                }
                println!("ok: missing key and changed public identity rejected");
                exercise(&provider, &id, &point)?;
                println!("ok: CSR, enrollment, pickup, in-memory mutual TLS 1.3");
                child(&id, &point)?;
                println!(
                    "ok: fresh process reopened the same key and repeated proof and mutual TLS"
                );
                Ok(())
            })();
            // Cleanup is owned by the creating process, including error paths.
            owner.delete()?;
            if provider.lookup(&id)?.is_some() {
                return Err("key still present after deletion");
            }
            println!("ok: deleted test key, reopening refused");
            tests
        }
        _ => Err("unknown lab mode"),
    }
}

#[cfg(not(windows))]
fn run() -> Result<()> {
    Err("requires Windows")
}

fn main() -> std::process::ExitCode {
    std::panic::set_hook(Box::new(|_| {}));
    match run() {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(stage) => {
            eprintln!("Windows key check stopped: {stage}");
            std::process::ExitCode::FAILURE
        }
    }
}
