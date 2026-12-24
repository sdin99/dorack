//! Test fixtures only. Linux connects directly to the local listener.
//! Windows reaches exactly one of three private lab sockets, without publishing TCP.
#[allow(dead_code)]
pub(crate) enum Route {
    Registration,
    Completion,
    Reader,
}

#[cfg(not(all(windows, feature = "windows-live")))]
pub(crate) async fn open(_: Route, port: u16) -> Option<tokio::net::TcpStream> {
    tokio::net::TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, port))
        .await
        .ok()
}

#[cfg(all(windows, feature = "windows-live"))]
pub(crate) use windows::*;

#[cfg(all(windows, feature = "windows-live"))]
mod windows {
    use super::Route;
    use serde_json::Value;
    use std::{
        env,
        os::windows::io::OwnedHandle,
        process::{Command, Stdio},
        time::Duration,
    };
    use tokio::{
        fs::File,
        io::{AsyncReadExt, AsyncWriteExt, Join, join},
        time::timeout,
    };

    type Pipes = Join<File, File>;

    fn lab_name(name: &str) -> bool {
        name.strip_prefix("dorack-grants-")
            .and_then(|s| s.strip_suffix("-windows"))
            .is_some_and(|s| s.len() == 12 && s.bytes().all(|v| v.is_ascii_hexdigit()))
    }

    fn pipe(role: &'static str) -> Option<Pipes> {
        let container = env::var("DORACK_BRIDGE").ok()?;
        if !lab_name(&container) {
            return None;
        }
        let mut child = Command::new("docker.exe")
            .args([
                "exec",
                "-i",
                &container,
                "node",
                "/test-input/mcp-lab/windows-pipe.mjs",
                role,
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .ok()?;
        let input = OwnedHandle::from(child.stdin.take()?);
        let output = OwnedHandle::from(child.stdout.take()?);
        // Bound blocked pipe reads even if the engine or a relay stalls.
        std::thread::spawn(move || {
            let start = std::time::Instant::now();
            while start.elapsed() < Duration::from_secs(15) {
                if !matches!(child.try_wait(), Ok(None)) {
                    return;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            let _ = child.kill();
            let _ = child.wait();
        });
        Some(join(
            File::from_std(output.into()),
            File::from_std(input.into()),
        ))
    }

    pub(crate) async fn open(route: Route, _port: u16) -> Option<Pipes> {
        pipe(match route {
            Route::Registration => "register",
            Route::Completion => "complete",
            Route::Reader => "read",
        })
    }

    pub(crate) async fn control(request: Value) -> Option<Value> {
        timeout(Duration::from_secs(12), async {
            let mut link = pipe("control")?;
            let mut body = serde_json::to_vec(&request).ok()?;
            if body.len() > 2048 {
                return None;
            }
            body.push(b'\n');
            link.write_all(&body).await.ok()?;
            link.flush().await.ok()?;
            let mut reply = Vec::new();
            link.take(8193).read_to_end(&mut reply).await.ok()?;
            if reply.len() > 8192 {
                return None;
            }
            serde_json::from_slice(&reply).ok()
        })
        .await
        .ok()?
    }
    #[test]
    fn require_a_single_generated_container() {
        assert!(lab_name("dorack-grants-abc123abc123-windows"));
        for s in [
            "",
            "--help",
            "dorack-grants-abc123abc123-tests",
            "dorack-grants-abc123abc12/-windows",
        ] {
            assert!(!lab_name(s));
        }
    }
}
