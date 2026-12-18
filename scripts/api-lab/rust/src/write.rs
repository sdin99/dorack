use crate::{
    Actor, App, Error, Result, header,
    view::{self, FIELDS, hash},
};
use axum::{
    Json,
    body::Bytes,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
};
use chrono::Utc;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, types::Uuid};
use std::sync::atomic::Ordering;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Edit {
    tags: Value,
}

fn bad(reason: &'static str) -> Error {
    Error(StatusCode::BAD_REQUEST, reason)
}
fn conflict(reason: &'static str) -> Error {
    Error(StatusCode::CONFLICT, reason)
}
async fn lookup(tx: &mut PgConnection, id: &str, lock: bool) -> Result<Option<Value>> {
    let suffix = if lock { "FOR UPDATE" } else { "" };
    let query = format!(
        "SELECT {FIELDS} FROM inventory.nodes WHERE id=$1 AND archived_at IS NULL {suffix}"
    );
    sqlx::query(&query)
        .bind(id)
        .fetch_optional(tx)
        .await?
        .as_ref()
        .map(|r| view::node(r, Utc::now().timestamp_millis()))
        .transpose()
}

pub async fn handler(
    State(app): State<App>,
    Path(id): Path<String>,
    h: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>> {
    let (kind, who) = match app.authenticate(&h).await? {
        Actor::Session(user) => ("session", user.to_string()),
        Actor::Key(name, true) => ("key", name),
        _ => return Err(Error(StatusCode::FORBIDDEN, "this API key is read-only")),
    };
    let missing = Error(StatusCode::NOT_FOUND, "not found");
    if !id
        .strip_prefix("vm-")
        .is_some_and(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
    {
        return Err(missing);
    }
    let Edit { tags } = serde_json::from_slice(&body).map_err(|_| bad("expected tags only"))?;
    let list = tags
        .as_array()
        .ok_or(bad("tags must be an array of strings"))?;
    if !list.iter().all(Value::is_string) {
        return Err(bad("tags must contain only strings"));
    }
    let expected = header(&h, "if-match");
    let key = header(&h, "idempotency-key")
        .map(|s| {
            Uuid::parse_str(s)
                .ok()
                .filter(|k| k.to_string().eq_ignore_ascii_case(s))
                .ok_or(bad("expected UUID Idempotency-Key"))
        })
        .transpose()?;
    let mut tx = app.db.begin().await?;
    let mut fingerprint = String::new();
    if let Some(key) = key {
        fingerprint =
            hash(&json!([kind,who,"PATCH",format!("/api/nodes/{id}"),expected,{"tags":tags}]));
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))")
            .bind(key.to_string())
            .execute(&mut *tx)
            .await?;
        let prior: Option<(String, String)> =
            sqlx::query_as("SELECT fingerprint,result FROM inventory.node_writes WHERE key=$1")
                .bind(key)
                .fetch_optional(&mut *tx)
                .await?;
        if let Some((stored, result)) = prior {
            if stored != fingerprint {
                return Err(conflict("key reused for another write"));
            }
            let current = lookup(&mut tx, &id, false)
                .await?
                .ok_or(conflict("result changed"))?;
            let receipt: Value =
                serde_json::from_str(&result).map_err(|_| conflict("result changed"))?;
            if receipt["nodes"] != hash(&json!([current["editVersion"]])) {
                return Err(conflict("result changed"));
            }
            tx.commit().await?;
            return Ok(Json(current));
        }
    }
    let current = lookup(&mut tx, &id, true).await?.ok_or(missing)?;
    let uid = current["uid"].as_str().unwrap();
    let version = current["editVersion"].as_str().unwrap();
    if expected.is_some_and(|s| {
        !s.is_empty() && s != format!("\"{uid}\"") && s != format!("\"{uid}:{version}\"")
    }) {
        return Err(Error(StatusCode::PRECONDITION_FAILED, "node changed"));
    }
    if current["type"] != "vm" {
        return Err(bad("expected lab VM"));
    }
    let query = format!(
        "UPDATE inventory.nodes SET tags=$1,updated_at=$2
        WHERE id=$3 AND archived_at IS NULL RETURNING {FIELDS}"
    );
    let saved = sqlx::query(&query)
        .bind(tags)
        .bind(Utc::now().naive_utc())
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    let value = view::node(&saved, Utc::now().timestamp_millis())?;
    if let Some(key) = key {
        let receipt = json!({"nodes":hash(&json!([value["editVersion"]]))});
        sqlx::query("INSERT INTO inventory.node_writes(key,fingerprint,result) VALUES($1,$2,$3)")
            .bind(key)
            .bind(fingerprint)
            .bind(receipt.to_string())
            .execute(&mut *tx)
            .await?;
        sqlx::query(
            "DELETE FROM inventory.node_writes WHERE created_at < now()-interval '24 hours'",
        )
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    app.events.fetch_add(1, Ordering::SeqCst);
    Ok(Json(value))
}
