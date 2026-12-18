use crate::{Result, sha};
use chrono::{DateTime, NaiveDateTime, SecondsFormat, Utc};
use serde_json::{Value, json};
use sqlx::{PgPool, Row, postgres::PgRow, types::Uuid};

const SWEEP: i64 = 300_000;
pub const FIELDS: &str = "id,uid,archived_at,type,parent_id,name,status::text AS status,meta,tags,position,created_at,updated_at";

fn iso(time: DateTime<Utc>) -> String {
    time.to_rfc3339_opts(SecondsFormat::Millis, true)
}

// node-write.ts sorts keys before JS serializes them. Array-index names
// enumerate first, then the remaining names compare as UTF-16 code units.
fn index(s: &str) -> Option<u32> {
    s.parse::<u32>()
        .ok()
        .filter(|n| *n < u32::MAX && n.to_string() == s)
}
fn canonical(v: &Value, out: &mut String) {
    match v {
        Value::Object(obj) => {
            let mut keys: Vec<_> = obj.keys().collect();
            keys.sort_by(|a, b| {
                index(a)
                    .unwrap_or(u32::MAX)
                    .cmp(&index(b).unwrap_or(u32::MAX))
                    .then_with(|| a.encode_utf16().cmp(b.encode_utf16()))
            });
            out.push('{');
            for (i, k) in keys.into_iter().enumerate() {
                if i != 0 {
                    out.push(',')
                }
                out.push_str(&serde_json::to_string(k).unwrap());
                out.push(':');
                canonical(&obj[k], out);
            }
            out.push('}');
        }
        Value::Array(a) => {
            out.push('[');
            for (i, x) in a.iter().enumerate() {
                if i != 0 {
                    out.push(',')
                }
                canonical(x, out);
            }
            out.push(']');
        }
        Value::Number(n) => out.push_str(ryu_js::Buffer::new().format(n.as_f64().unwrap())),
        _ => out.push_str(&v.to_string()),
    }
}
pub fn hash(v: &Value) -> String {
    let mut out = String::new();
    canonical(v, &mut out);
    sha(out)
}
fn version(node: &Value) -> Result<String> {
    let mut edit = json!({});
    for k in [
        "id", "uid", "type", "name", "tags", "parentId", "position", "meta",
    ] {
        edit[k] = node[k].clone();
    }
    let meta = edit["meta"].as_object_mut().ok_or(crate::Error(
        axum::http::StatusCode::INTERNAL_SERVER_ERROR,
        "unavailable",
    ))?;
    meta.remove("observed");
    let manual = meta
        .remove("manual")
        .filter(|m| !m.is_null())
        .unwrap_or(json!({}));
    edit["manual"] = manual;
    Ok(hash(&edit))
}

pub fn health(meta: &Value, now: i64) -> Value {
    let sw = &meta["softwareProbes"];
    let mut keys = Vec::<&str>::new();
    if meta["probe"]["type"].is_string() {
        keys.push("infra");
    }
    let mut ids: Vec<_> = sw
        .as_object()
        .into_iter()
        .flat_map(|m| m.keys().map(String::as_str))
        .collect();
    ids.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    let installed = meta["software"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or(std::slice::from_ref(&meta["software"]));
    for id in installed.iter().filter_map(Value::as_str).chain(ids) {
        if id != "infra" && sw[id]["type"].is_string() && !keys.contains(&id) {
            keys.push(id);
        }
    }
    let primary = meta["statusPrimary"]
        .as_str()
        .filter(|id| keys.contains(id))
        .or(keys.first().copied());
    let mut checks = json!({});
    let mut failures = vec![];
    let paused = meta["maintenance"] == true;
    for id in keys {
        let (probe, reading) = if id == "infra" {
            (&meta["probe"], &meta["observed"]["health"])
        } else {
            (&sw[id], &meta["observed"]["software"][id]["health"])
        };
        let requested = probe["intervalMs"].as_i64().unwrap_or(0);
        let period = if id != "infra" && requested > SWEEP {
            ((requested - 501) / SWEEP + 1) * SWEEP
        } else {
            SWEEP
        };
        let valid = period
            * probe["freshnessMultiplier"]
                .as_i64()
                .filter(|n| (2..=10).contains(n))
                .unwrap_or(2);
        let stamp = reading["lastCheckedAt"]
            .as_str()
            .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
            .map(|d| d.timestamp_millis());
        let (status, reason) = if paused {
            ("maintenance", "maintenance")
        } else if reading.is_null() || reading["awaitingCheck"] == true {
            ("unknown", "pending")
        } else {
            match stamp {
                Some(t) if t <= now && now - t > valid => ("unknown", "stale"),
                Some(t) if t <= now => (reading["status"].as_str().unwrap_or("invalid"), "result"),
                _ => ("unknown", "invalidTime"),
            }
        };
        if Some(id) != primary && status == "err" {
            failures.push(id)
        }
        checks[id] = json!({"status":status,"reason":reason,"periodMs":period,"validForMs":valid});
    }
    let fallback = if paused { "maintenance" } else { "unmonitored" };
    let main = &checks[primary.unwrap_or("")];
    json!({"primary":primary,"checks":checks,"extraFailures":failures,
        "status":main["status"].as_str().unwrap_or(fallback),"reason":main["reason"].as_str().unwrap_or(fallback)})
}

pub fn node(row: &PgRow, now: i64) -> Result<Value> {
    let archived = row
        .try_get::<Option<DateTime<Utc>>, _>("archived_at")?
        .map(iso);
    let mut node = json!({"id":row.try_get::<&str,_>("id")?,"uid":row.try_get::<Uuid,_>("uid")?.to_string(),
        "type":row.try_get::<&str,_>("type")?,"name":row.try_get::<&str,_>("name")?,"archivedAt":archived});
    if archived.is_some() {
        return Ok(node);
    }
    node["status"] = json!(row.try_get::<&str, _>("status")?);
    node["parentId"] = json!(row.try_get::<Option<String>, _>("parent_id")?);
    node["position"] = row
        .try_get::<Option<Value>, _>("position")?
        .unwrap_or(Value::Null);
    node["tags"] = row.try_get("tags")?;
    node["meta"] = row.try_get("meta")?;
    node["currentHealth"] = health(&node["meta"], now);
    node["monitored"] = json!(!node["currentHealth"]["primary"].is_null());
    node["editVersion"] = json!(version(&node)?);
    node["createdAt"] = json!(iso(row
        .try_get::<NaiveDateTime, _>("created_at")?
        .and_utc()));
    node["updatedAt"] = json!(iso(row
        .try_get::<NaiveDateTime, _>("updated_at")?
        .and_utc()));
    Ok(node)
}

pub async fn inventory(db: &PgPool) -> Result<Value> {
    let mut tx = db
        .begin_with("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .await?;
    let rows = sqlx::query(&format!("SELECT {FIELDS} FROM inventory.nodes"))
        .fetch_all(&mut *tx)
        .await?;
    let links =
        sqlx::query("SELECT id,source_id,target_id,type,meta,created_at FROM inventory.edges")
            .fetch_all(&mut *tx)
            .await?;
    tx.commit().await?;
    let now = Utc::now().timestamp_millis();
    let (mut nodes, mut archived, mut edges) = (vec![], vec![], vec![]);
    for row in rows {
        let n = node(&row, now)?;
        if n["archivedAt"].is_null() {
            nodes.push(n)
        } else {
            archived.push(n)
        }
    }
    for row in links {
        edges.push(json!({"id":row.try_get::<Uuid,_>("id")?.to_string(),
            "sourceId":row.try_get::<&str,_>("source_id")?,"targetId":row.try_get::<&str,_>("target_id")?,
            "type":row.try_get::<&str,_>("type")?,"meta":row.try_get::<Value,_>("meta")?,
            "createdAt":iso(row.try_get::<NaiveDateTime,_>("created_at")?.and_utc())}));
    }
    Ok(json!({"nodes":nodes,"archivedNodes":archived,"edges":edges,
        "collector":{"enabled":true,"intervalMs":SWEEP,"freshnessMultiplier":2,"postgresTargets":[]}}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn freshness_includes_the_last_millisecond() {
        let data = json!({
            "probe": {"type":"tcp","freshnessMultiplier":3},
            "observed": {"health":{"status":"warn","lastCheckedAt":"1970-01-01T00:00:00.000Z"}}
        });
        assert_eq!(health(&data, 3 * SWEEP)["status"], "warn");
        assert_eq!(health(&data, 3 * SWEEP + 1)["reason"], "stale");
        assert_eq!(health(&data, -1)["reason"], "invalidTime");
    }

    #[test]
    fn software_period_and_secondary_failure() {
        let data = json!({
            "software":["b","a"],"statusPrimary":"a",
            "softwareProbes":{"b":{"type":"tcp"},"a":{"type":"tcp","intervalMs":310000}},
            "observed":{"software":{
                "b":{"health":{"status":"err","lastCheckedAt":"1970-01-01T00:00:00Z"}},
                "a":{"health":{"status":"ok","lastCheckedAt":"1970-01-01T00:00:00Z"}}
            }}
        });
        let current = health(&data, SWEEP);
        assert_eq!(current["status"], "ok");
        assert_eq!(current["extraFailures"], json!(["b"]));
        assert_eq!(current["checks"]["a"]["periodMs"], 2 * SWEEP);
    }
}
