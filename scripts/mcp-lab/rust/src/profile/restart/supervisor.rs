use super::*;
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::mpsc::{self, Receiver},
    thread,
    time::{Duration, Instant},
};
use store::Receipt;

const LIMIT: Duration = Duration::from_secs(40);

struct Worker {
    child: Child,
    events: Receiver<serde_json::Value>,
}
impl Worker {
    fn spawn(dir: &Path, mode: &str) -> Result<Self> {
        let executable = env::current_exe().map_err(|_| "executable")?;
        let mut command = if mode == "offline-mcp" {
            Command::new(executable.with_file_name("dorack-mock.exe"))
        } else {
            let mut child = Command::new(executable);
            child.arg(mode);
            child
        };
        command.current_dir(dir).env_clear();
        #[cfg(feature = "windows-live")]
        for name in [
            "DORACK_BRIDGE",
            "SystemRoot",
            "PATH",
            "USERPROFILE",
            "LOCALAPPDATA",
            "TEMP",
            "TMP",
        ] {
            if let Some(value) = env::var_os(name) {
                command.env(name, value);
            }
        }
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "spawn")?;
        let mut output = io::BufReader::new(child.stdout.take().unwrap());
        let (tx, events) = mpsc::sync_channel(4);
        thread::spawn(move || {
            while let Ok(event) = receive(&mut output) {
                if tx.send(event).is_err() {
                    break;
                }
            }
        });
        Ok(Self { child, events })
    }
    fn next(&self) -> Result<Event> {
        let value = self
            .events
            .recv_timeout(LIMIT)
            .map_err(|_| "child event missing")?;
        serde_json::from_value(value).map_err(|_| "unknown child event")
    }
    #[cfg(feature = "windows-live")]
    fn receipts(&self, expected: &[faults::Receipt]) -> Result<()> {
        for &value in expected {
            if !matches!(self.next()?,Event::Received(actual) if actual==value) {
                return Err("device trace");
            }
            println!("  device: {value:?}");
        }
        Ok(())
    }
    fn write(&mut self, data: &impl Serialize) -> Result<()> {
        send(self.child.stdin.as_mut().ok_or("closed")?, data)
    }
    fn finish(mut self, cut: bool) -> Result<bool> {
        if cut {
            if self
                .child
                .try_wait()
                .map_err(|_| "premature exit check")?
                .is_some()
            {
                return Ok(false);
            }
            self.child.kill().map_err(|_| "termination request")?;
        }
        if !cut {
            drop(self.child.stdin.take());
        }
        let start = Instant::now();
        while start.elapsed() < LIMIT {
            if let Some(status) = self.child.try_wait().map_err(|_| "wait")? {
                return Ok(if cut {
                    status.code() == Some(1)
                } else {
                    status.success()
                });
            }
            thread::sleep(Duration::from_millis(10));
        }
        Err("termination unconfirmed")
    }
}

// The only producer of this capability is the live supervisor. Its target
// comes from a private pipe before the creator relinquishes ownership.
pub(crate) struct Cleanup(Digest, Digest);
impl Cleanup {
    pub(crate) fn target(self) -> (Digest, Digest) {
        (self.0, self.1)
    }
}
struct Held {
    claim: Claim,
    bytes: Vec<u8>,
}
impl Held {
    fn record(claim: Claim, run: Digest, file: &Receipt) -> Result<Self> {
        if claim.run != run
            || claim.account != cng::account()?
            || claim.scope != SCOPE
            || claim.id == [0; 32]
            || claim.point_hash == [0; 32]
        {
            return Err("invalid ownership record");
        }
        let bytes = serde_json::to_vec(&claim).map_err(|_| "receipt format")?;
        file.save(&bytes)?;
        Ok(Self { claim, bytes })
    }
    fn authorize(self, file: &Receipt, exited: bool) -> Result<Cleanup> {
        if !exited || self.claim.account != cng::account()? {
            return Err("cleanup withheld");
        }
        file.check(&self.bytes)?;
        Ok(Cleanup(self.claim.id, self.claim.point_hash))
    }
}

fn one(
    root: &Path,
    evidence: &Path,
    case: Case,
    #[cfg(feature = "windows-live")] settings: Option<&crate::wire::Setup>,
) -> Result<()> {
    use Case::*;
    let file = &Receipt::new(evidence)?;
    let run = fresh()?;
    let dir = root.join(hex(&run));
    fs::create_dir(&dir).map_err(|_| "lab directory")?;
    let mut a = Worker::spawn(&dir, "--register-child")?;
    let mut held = None;
    let mut accepted = false;
    let setup = (|| {
        a.write(&(run, case, evidence))?;
        #[cfg(feature = "windows-live")]
        if let Some(settings) = settings {
            a.write(settings)?;
        }
        let Event::Created(claim) = a.next()? else {
            return Err("missing claim");
        };
        held = Some(Held::record(claim, run, file)?);
        a.write(&run)?;
        if !matches!(a.next()?, Event::HandedOff) {
            return Err("no handoff");
        }
        accepted = true;
        #[cfg(feature = "windows-live")]
        if let Integrated(trial) = case {
            let Event::Pinned(pins) = a.next()? else {
                return Err("missing original pin");
            };
            let trust = live::trust(settings.ok_or("missing setup")?)?;
            if pins.trust.binding != trust.binding
                || pins.trust.ca != trust.ca
                || pins.reference_hash != sha(&held.as_ref().unwrap().claim.id)
            {
                return Err("pin binding");
            }
            a.write(&pins.original.ok_or("missing fingerprint")?)?;
            if trial.hold() {
                live::control("barrier")?;
                return Ok((pins, true));
            }
            a.receipts(trial.creator().1)?;
            let cut = trial.stop().is_some();
            match (a.next()?, cut) {
                (Event::Finished(_), false) | (Event::Checkpoint(_), true) => {
                    return Ok((pins, cut));
                }
                _ => return Err("wrong live checkpoint"),
            }
        }
        let cut = matches!(
            case,
            Bound | Stored | Sent | Lost | BeforeConfirm | Spent | RetryLost
        );
        match (a.next()?, cut) {
            (Event::Finished(pins), false) | (Event::Checkpoint(pins), true) => Ok((pins, cut)),
            _ => Err("wrong checkpoint"),
        }
    })();
    // Never request a forced exit before the durable handoff. On setup
    // errors, closing stdin lets the creator unwind its own cleanup guard.
    let ok = a.finish(matches!(setup, Ok((_, true))))?;
    if !accepted {
        return Err("handoff incomplete; review isolated lab");
    }
    let held = held.ok_or("ownership lost")?;
    let mut exited = true;
    let recovery = (|| {
        let (pins, cut) = setup?;
        if !ok
            || pins.reference_hash != sha(&held.claim.id)
            || (case == Bound) != pins.original.is_none()
        {
            return Err("creator did not reach expected boundary");
        }
        println!("  creator exited, forced={cut}");
        let count = match case {
            Spent => 3,
            #[cfg(feature = "windows-live")]
            Integrated(trial) => {
                live::control("restart")?;
                match trial {
                    faults::Trial::Spent => 3,
                    faults::Trial::Audit => 0,
                    _ => 1,
                }
            }
            _ => 1,
        };
        for _ in 0..count {
            let mut b = Worker::spawn(&dir, "--resume-child")?;
            exited = false;
            let response = (|| {
                b.write(&(&pins, case))?;
                #[cfg(feature = "windows-live")]
                if let Some(settings) = settings {
                    b.write(settings)?;
                    let Integrated(trial) = case else {
                        return Err("wrong trial");
                    };
                    let (stage, outcome, receipts) = trial.recovery();
                    println!("  restart: {stage:?}");
                    b.receipts(receipts)?;
                    if outcome != Outcome::Ready {
                        if !matches!(b.next()?, Event::Blocked) {
                            return Err("unexpected MCP startup");
                        }
                        return Ok(Some(Event::Blocked));
                    }
                    if !matches!(b.next()?, Event::Serving) {
                        return Err("MCP startup");
                    }
                    exercise_rpc(&mut b, Some(trial))?;
                    return Ok(None);
                }
                b.next().map(Some)
            })();
            let success = b.finish(false)?;
            exited = true;
            match response {
                Ok(Some(Event::Verified(report))) if success => {
                    println!("  recovery child exited, {report:?}")
                }
                #[cfg(feature = "windows-live")]
                Ok(Some(Event::Blocked)) if success => println!("  blocked without MCP"),
                Ok(None) if success => {
                    println!("  recovered process exited after the explicit call")
                }
                Err(stage) => return Err(stage),
                _ => return Err("recovery child"),
            }
        }
        Ok(())
    })();
    // Cleanup is independent of recovery success. A lookup error, missing
    // proof, or an unconfirmed child exit leaves the record in place.
    let id = held.claim.id;
    let permit = held.authorize(file, exited)?;
    let provider = cng::Provider::restart()?;
    provider.cleanup(permit)?;
    if provider.lookup(&id)?.is_some() {
        return Err("absence not confirmed");
    }
    file.finish()?;
    println!("  deleted once, absence confirmed");
    recovery
}
pub(super) fn suite() -> Result<()> {
    use Case::*;
    let directory = |name| {
        env::var_os(name)
            .map(PathBuf::from)
            .ok_or("missing lab directory")
    };
    let root = directory("DORACK_PROFILE_LAB")?;
    let evidence = directory("DORACK_RECEIPT_LAB")?;
    let cases = [
        Normal,
        Bound,
        Stored,
        Sent,
        Lost,
        BeforeConfirm,
        Spent,
        RetryLost,
        Corrupt,
        Substitute,
    ];
    for case in cases {
        println!("restart: {case:?}");
        one(
            &root,
            &evidence,
            case,
            #[cfg(feature = "windows-live")]
            None,
        )?;
        println!("  verified");
    }
    println!(
        "ok: {} cases, one creation, deletion and absence check per case",
        cases.len()
    );
    Ok(())
}

#[cfg(feature = "windows-live")]
pub(super) fn integrated(settings: &crate::wire::Setup, trial: faults::Trial) -> Result<()> {
    let directory = |name| {
        env::var_os(name)
            .map(PathBuf::from)
            .ok_or("missing lab directory")
    };
    one(
        &directory("DORACK_PROFILE_LAB")?,
        &directory("DORACK_RECEIPT_LAB")?,
        Case::Integrated(trial),
        Some(settings),
    )
}

#[cfg(feature = "windows-live")]
pub(super) fn rpc_control() -> Result<()> {
    let dir = env::current_dir().map_err(|_| "directory")?;
    let mut worker = Worker::spawn(&dir, "offline-mcp")?;
    let result = exercise_rpc(&mut worker, None);
    if !worker.finish(false)? {
        return Err("offline MCP exit");
    }
    result?;
    println!("ok: offline MCP discovery, list, argument rejection and summary");
    Ok(())
}

#[cfg(feature = "windows-live")]
fn unavailable(reply: &serde_json::Value, id: u8) -> bool {
    *reply
        == serde_json::json!({"jsonrpc":"2.0","id":id,"result":{
            "resultType":"complete","isError":true,
            "content":[{"type":"text","text":"Unavailable"}]
        }})
}

#[cfg(feature = "windows-live")]
fn exercise_rpc(b: &mut Worker, trial: Option<faults::Trial>) -> Result<()> {
    use serde_json::{Value, json};
    let live = trial.is_some();
    let mut request = |id: u8, method: &str, mut p: Value| -> Result<Value> {
        p["_meta"] = json!({
            "io.modelcontextprotocol/protocolVersion":"2026-07-28",
            "io.modelcontextprotocol/clientInfo":{"name":"lab","version":"1"},
            "io.modelcontextprotocol/clientCapabilities":{}
        });
        b.write(&json!({"jsonrpc":"2.0","id":id,"method":method,"params":p}))?;
        let reply = b
            .events
            .recv_timeout(LIMIT)
            .map_err(|_| "missing MCP response")?;
        if reply["id"] != id || reply["jsonrpc"] != "2.0" {
            return Err("unexpected MCP response");
        }
        let text = reply.to_string();
        if [
            "C3_PRIVATE_",
            "dorack_mcp_",
            "BEGIN ",
            "Bearer ",
            "example.com",
        ]
        .iter()
        .any(|s| text.contains(s))
        {
            return Err("private MCP output");
        }
        Ok(reply)
    };
    let discovery = request(0, "server/discover", json!({}))?;
    if discovery["result"]["capabilities"] != json!({"tools":{}}) {
        return Err("MCP discovery");
    }
    let list = request(1, "tools/list", json!({}))?;
    let tool: Value =
        serde_json::from_str(include_str!("../../../../tool.json")).map_err(|_| "tool")?;
    if list["result"]["tools"] != json!([tool]) {
        return Err("unexpected tools");
    }
    let invalid = request(
        2,
        "tools/call",
        json!({"name":"get_status_summary","arguments":{"uid":"C3_PRIVATE_"}}),
    )?;
    if invalid["error"]["code"] != -32602 {
        return Err("invalid arguments accepted");
    }
    if live {
        live::control("ready")?;
    }
    let mut call = |id| {
        request(
            id,
            "tools/call",
            json!({"name":"get_status_summary","arguments":{}}),
        )
    };
    let first = call(3)?;
    use faults::Trial::*;
    match trial {
        Some(Resume) => {
            check_summary(&first, true)?;
            // Keep the same process and cached session across both stops.
            live::control("review")?;
            if !unavailable(&call(4)?, 4) {
                return Err("expected stale session rejection");
            }
            live::control("retry")?;
            check_summary(&call(5)?, true)?;
            println!("  MCP summaries received=2, one stale session denied");
        }
        Some(StopFirst | StopSession | StopRead | LostRead) => {
            if !unavailable(&first, 3) {
                return Err("expected sanitized failure");
            }
            println!("  MCP first call unavailable, summaries received=0");
            if trial == Some(LostRead) {
                live::control("retry")?;
                check_summary(&call(4)?, true)?;
                println!("  MCP explicit retry, summaries received=1");
            }
        }
        _ => {
            check_summary(&first, live)?;
            if live {
                println!(
                    "  MCP list and invalid arguments created no sessions; six counts verified"
                );
            }
        }
    }
    Ok(())
}

#[cfg(feature = "windows-live")]
fn check_summary(output: &serde_json::Value, live: bool) -> Result<()> {
    use serde_json::{Value, json};
    let summary = if live {
        json!({"ok":1,"warn":2,"err":3,"unknown":4,"unmonitored":5,"maintenance":6})
    } else {
        json!({"ok":4,"warn":1,"err":1,"unknown":1,"unmonitored":1,"maintenance":0})
    };
    let result = &output["result"];
    let text = result["content"][0]["text"]
        .as_str()
        .and_then(|s| serde_json::from_str::<Value>(s).ok());
    if result["structuredContent"] != summary
        || text.as_ref() != Some(&summary)
        || result["content"].as_array().map(Vec::len) != Some(1)
        || result["isError"] == true
        || result["resultType"] != "complete"
        || result["content"][0]["type"] != "text"
        || result["content"][0].as_object().map(|o| o.len()) != Some(2)
        || result.as_object().is_none_or(|o| {
            o.keys().any(|k| {
                !matches!(
                    k.as_str(),
                    "structuredContent" | "content" | "isError" | "resultType"
                )
            })
        })
    {
        return Err("first summary mismatch");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(feature = "windows-live")]
    #[test]
    fn first_call_denial_must_be_generic_and_empty_of_results() {
        use rmcp::model::{CallToolResponse, CallToolResult, ContentBlock};
        use serde_json::json;
        let error = CallToolResponse::Complete(CallToolResult::error(vec![ContentBlock::text(
            "Unavailable",
        )]));
        let response =
            json!({"jsonrpc":"2.0","id":3,"result":rmcp::model::ServerResult::from(error)});
        assert!(unavailable(&response, 3));
        assert!(!unavailable(&response, 4));
        for (path, extra) in [
            ("/result/content/0/text", json!("denied")),
            ("/result/isError", json!(false)),
            ("/id", json!(4)),
        ] {
            let mut other = response.clone();
            *other.pointer_mut(path).unwrap() = extra;
            assert!(!unavailable(&other, 3));
        }
        let mut leaked = response;
        leaked["result"]["structuredContent"] = json!({"ok":0});
        assert!(!unavailable(&leaked, 3));
    }
    fn directory() -> PathBuf {
        let dir =
            PathBuf::from(env::var_os("DORACK_PROFILE_LAB").unwrap()).join(hex(&fresh().unwrap()));
        fs::create_dir(&dir).unwrap();
        dir
    }
    fn claim(run: Digest) -> Claim {
        Claim {
            run,
            account: cng::account().unwrap(),
            scope: SCOPE.into(),
            id: fresh().unwrap(),
            point_hash: fresh().unwrap(),
        }
    }
    #[test]
    fn only_live_run_and_verified_exit_authorize_cleanup() {
        let dir = directory();
        let file = Receipt::new(&dir).unwrap();
        let run = fresh().unwrap();
        assert!(Held::record(claim(fresh().unwrap()), run, &file).is_err());
        let mut wrong = claim(run);
        wrong.scope.clear();
        assert!(Held::record(wrong, run, &file).is_err());
        let held = Held::record(claim(run), run, &file).unwrap();
        assert!(Held::record(claim(run), run, &file).is_err());
        assert!(held.authorize(&file, false).is_err());
        file.finish().unwrap();
        let held = Held::record(claim(run), run, &file).unwrap();
        let expected = (held.claim.id, held.claim.point_hash);
        assert_eq!(held.authorize(&file, true).unwrap().target(), expected);
    }
    #[test]
    fn lost_and_substituted_receipts_never_authorize_cleanup() {
        let file = Receipt::new(&directory()).unwrap();
        let run = fresh().unwrap();
        let held = Held::record(claim(run), run, &file).unwrap();
        file.finish().unwrap();
        assert!(held.authorize(&file, true).is_err());
        let held = Held::record(claim(run), run, &file).unwrap();
        file.finish().unwrap();
        let _replacement = Held::record(claim(run), run, &file).unwrap();
        assert!(held.authorize(&file, true).is_err());
    }
    #[test]
    fn same_key_and_issuer_do_not_authorize_another_leaf() {
        let (params, key, ca) = authority().unwrap();
        let issuer = Issuer::from_params(&params, &key);
        let device = KeyPair::generate_for(&PKCS_ECDSA_P256_SHA256).unwrap();
        let first = issue(&device, &issuer).unwrap();
        let second = issue(&device, &issuer).unwrap();
        let peer = sha(&device.subject_public_key_info());
        certificate::check_leaf(
            &ca,
            &second.der,
            &Expected {
                peer: hex(&peer),
                serial: second.serial.clone(),
                start: second.start,
                end: second.end,
            },
        )
        .unwrap();
        assert!(bound(&first, Some(first.fingerprint)).is_ok());
        assert_eq!(
            bound(&second, Some(first.fingerprint)),
            Err("original replaced")
        );
        assert!(bound(&first, None).is_err());
    }
}
