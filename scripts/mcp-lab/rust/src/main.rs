//! Lab only: no credentials, network client, live backend or configurable targets.
use rmcp::{ErrorData, RoleServer, ServerHandler, ServiceExt, model::*, service::RequestContext};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    borrow::Cow,
    sync::atomic::{AtomicUsize, Ordering},
    time::Duration,
};
use tokio::io::{self, AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

const MODERN: &str = "2026-07-28";
const LEGACY: &str = "2025-11-25";
const COUNT: u32 = 8;
const LIMIT: usize = 16384;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Summary {
    ok: u32,
    warn: u32,
    err: u32,
    unknown: u32,
    unmonitored: u32,
    maintenance: u32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Fixture {
    body: String,
    approved: Option<bool>,
    revoked: Option<bool>,
    expires_at: Option<u64>,
    scope: Option<String>,
    paused: Option<bool>,
    audit: Option<bool>,
    status: Option<u16>,
    delay: Option<u64>,
    oversize: Option<bool>,
}

impl Fixture {
    async fn read(&self, slow: bool) -> Option<Value> {
        if self.approved == Some(false)
            || self.revoked == Some(true)
            || self.paused == Some(true)
            || self.expires_at.unwrap_or(u64::MAX) <= 1
            || self.scope.as_deref().unwrap_or("status.summary.read") != "status.summary.read"
            || self.status.unwrap_or(200) != 200
        {
            return None;
        }
        let ms = if slow { 250 } else { self.delay.unwrap_or(0) };
        if ms > 0 {
            tokio::time::sleep(Duration::from_millis(ms)).await;
        }
        let mut body = self.body.clone();
        if self.oversize == Some(true) {
            body.push_str(&" ".repeat(1024));
        }
        if body.len() > 1024 {
            return None;
        }
        // Struct decoding rejects duplicate, absent, extra and non-u32 fields.
        let s: Summary = serde_json::from_str(&body).ok()?;
        let values = [s.ok, s.warn, s.err, s.unknown, s.unmonitored, s.maintenance];
        if values.iter().any(|n| *n > 10000)
            || values.iter().sum::<u32>() != COUNT
            || self.audit == Some(false)
        {
            return None;
        }
        Some(json!(s))
    }
}

struct Mock {
    fixtures: Vec<Fixture>,
    mode: String,
    next: AtomicUsize,
}

impl ServerHandler for Mock {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_protocol_version(ProtocolVersion::V_2025_11_25)
            .with_server_info(Implementation::new("dorack-mock", "0.0.0"))
    }
    fn supported_protocol_versions(&self) -> Cow<'static, [ProtocolVersion]> {
        Cow::Owned(vec![
            ProtocolVersion::V_2026_07_28,
            ProtocolVersion::V_2025_11_25,
        ])
    }
    async fn list_tools(
        &self,
        _: Option<PaginatedRequestParams>,
        _: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        let tool = serde_json::from_str(include_str!("../../tool.json")).unwrap();
        Ok(ListToolsResult::with_all_items(vec![tool]))
    }
    async fn call_tool(
        &self,
        req: CallToolRequestParams,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        if req.name != "get_status_summary" || !req.arguments.is_some_and(|a| a.is_empty()) {
            return Err(ErrorData::invalid_params("Invalid request", None));
        }
        let i = if self.mode == "suite" {
            self.next.fetch_add(1, Ordering::Relaxed)
        } else {
            0
        };
        let slow = self.mode == "slow";
        let read = async { self.fixtures.get(i)?.read(slow).await };
        let result = tokio::select! {
            _ = ctx.ct.cancelled() => None,
            r = tokio::time::timeout(Duration::from_millis(if slow {500} else {80}), read) => r.ok().flatten(),
        };
        let result = match result {
            Some(value) if !ctx.ct.is_cancelled() => CallToolResult::structured(value),
            _ => CallToolResult::error(vec![ContentBlock::text("Unavailable")]),
        };
        Ok(CallToolResponse::Complete(result))
    }
}

// JSON maps discard duplicate names. Compare separators outside strings to
// the number of distinct members before sending a frame to the SDK.
fn unique(raw: &[u8], v: &Value) -> bool {
    fn members(v: &Value) -> usize {
        match v {
            Value::Array(a) => a.iter().map(members).sum(),
            Value::Object(m) => m.len() + m.values().map(members).sum::<usize>(),
            _ => 0,
        }
    }
    let (mut quoted, mut escape, mut count) = (false, false, 0);
    for &c in raw {
        if escape {
            escape = false;
        } else if quoted && c == b'\\' {
            escape = true;
        } else if c == b'"' {
            quoted = !quoted;
        } else if !quoted && c == b':' {
            count += 1;
        }
    }
    members(v) == count
}

fn valid_id(v: &Value) -> bool {
    v.is_string() || v.as_i64().is_some_and(|i| i.unsigned_abs() < (1_u64 << 53))
}

fn check(v: &Value, legacy: &mut bool, ready: &mut bool) -> Result<(), Value> {
    let invalid = json!({"code":-32602,"message":"Invalid request"});
    let p = &v["params"];
    let method = v["method"].as_str().ok_or_else(|| invalid.clone())?;
    if v["jsonrpc"] != "2.0" {
        return Err(invalid);
    }
    if v.get("id").is_none() {
        if *legacy && method == "notifications/initialized" {
            *ready = true;
            return Ok(());
        }
        return if method == "notifications/cancelled" {
            Ok(())
        } else {
            Err(invalid)
        };
    }
    if !valid_id(&v["id"]) {
        return Err(invalid);
    }
    let version = p["_meta"].get("io.modelcontextprotocol/protocolVersion");
    let init = method == "initialize";
    if init || !*legacy || version.is_some() {
        let ver = if init {
            &p["protocolVersion"]
        } else {
            version.unwrap_or(&Value::Null)
        };
        if ver != if init { LEGACY } else { MODERN } || (*legacy && !init) {
            return Err(
                json!({"code":-32022,"message":"Unsupported protocol version",
                "data":{"supported":[MODERN,LEGACY],"requested":ver.as_str().filter(|s| s.len()==10 && s.bytes().all(|b|b.is_ascii_digit()||b==b'-')).unwrap_or("unknown")}}),
            );
        }
    }
    match method {
        "initialize"
            if !*legacy
                && p["capabilities"].is_object()
                && p["clientInfo"]["name"].is_string()
                && p["clientInfo"]["version"].is_string() =>
        {
            *legacy = true
        }
        "initialize" => return Err(invalid),
        _ if *legacy && !*ready => return Err(invalid),
        "server/discover" | "ping" | "tools/list" => (),
        "tools/call" => {
            if p["name"] != "get_status_summary"
                || !p["arguments"].as_object().is_some_and(|a| a.is_empty())
                || p.as_object().is_none_or(|m| {
                    m.keys()
                        .any(|k| !matches!(k.as_str(), "name" | "arguments" | "_meta"))
                })
            {
                return Err(invalid);
            }
        }
        _ => return Err(json!({"code":-32601,"message":"Method not found"})),
    }
    Ok(())
}

async fn frames(mut writer: io::DuplexStream) -> io::Result<()> {
    let mut input = BufReader::new(io::stdin());
    let (mut legacy, mut ready) = (false, false);
    loop {
        let mut line = Vec::new();
        let n = (&mut input)
            .take((LIMIT + 1) as u64)
            .read_until(b'\n', &mut line)
            .await?;
        if n == 0 || n > LIMIT || !line.ends_with(b"\n") {
            return Ok(());
        }
        let v = serde_json::from_slice::<Value>(&line).unwrap_or(Value::Null);
        let result = if v.is_object() && unique(&line, &v) {
            check(&v, &mut legacy, &mut ready)
        } else {
            Err(json!({"code":-32600,"message":"Invalid request"}))
        };
        if let Err(error) = result {
            if v.get("id").is_some() || !v.is_object() {
                let response = json!({"jsonrpc":"2.0","id":v.get("id").filter(|id|valid_id(id)),"error":error});
                io::stdout()
                    .write_all(format!("{response}\n").as_bytes())
                    .await?;
            }
        } else {
            writer.write_all(&line).await?;
        }
    }
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let server = Mock {
        fixtures: serde_json::from_str(include_str!("../../fixtures.json")).unwrap(),
        mode: std::env::var("DORACK_MOCK").unwrap_or_default(),
        next: AtomicUsize::new(0),
    };
    let (writer, reader) = io::duplex(LIMIT);
    tokio::select! {
        _ = frames(writer) => (),
        _ = async { if let Ok(s) = server.serve((reader,io::stdout())).await {let _ = s.waiting().await;} } => (),
    }
}
