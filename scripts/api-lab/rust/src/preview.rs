use crate::{Actor, App, Error, Result, header, view};
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use chrono::{DateTime, Utc};
use serde_json::{Value, json};
use sqlx::{PgConnection, types::Uuid};
use std::collections::HashSet;

fn conflict() -> Error {
    Error(StatusCode::CONFLICT, "review_required")
}
fn unavailable() -> Error {
    Error(StatusCode::SERVICE_UNAVAILABLE, "unavailable")
}

pub async fn handler(State(app): State<App>, Path(id): Path<String>, h: HeaderMap) -> Response {
    let auth = match app.authenticate(&h).await {
        Ok(a) => a,
        Err(e) => return e.into_response(),
    };
    let response = match read(&app, auth, &id, &h).await {
        Ok(v) => Json(v).into_response(),
        Err(Error(StatusCode::INTERNAL_SERVER_ERROR, _)) => unavailable().into_response(),
        Err(err) => err.into_response(),
    };
    ([("cache-control", "no-store")], response).into_response()
}

#[derive(PartialEq)]
struct Grant {
    uids: Vec<Uuid>,
    expires: DateTime<Utc>,
}

async fn access(tx: &mut PgConnection, id: Uuid, user: Uuid) -> Result<Grant> {
    let (mut uids, expires): (Vec<Uuid>, DateTime<Utc>) = sqlx::query_as(
        "SELECT node_uids,expires_at FROM auth.summary_keys WHERE id=$1 AND issuer_id=$2
        AND issued_at IS NOT NULL AND revoked_at IS NULL AND suspended_at IS NULL
        AND scope='status.summary.read' AND policy_version=1",
    )
    .bind(id)
    .bind(user)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(conflict)?;
    uids.sort_unstable();
    if uids.is_empty() || uids.windows(2).any(|w| w[0] == w[1]) {
        return Err(conflict());
    }
    if sqlx::query("SELECT id FROM auth.users WHERE id=$1 FOR SHARE")
        .bind(user)
        .fetch_optional(&mut *tx)
        .await?
        .is_none()
    {
        return Err(conflict());
    }
    let readable:Vec<Uuid>=sqlx::query_scalar(
        "SELECT uid FROM inventory.nodes WHERE archived_at IS NULL AND uid=ANY($1) ORDER BY uid FOR SHARE")
        .bind(&uids).fetch_all(&mut *tx).await?;
    if readable != uids || expires.timestamp_millis() <= Utc::now().timestamp_millis() {
        return Err(conflict());
    }
    Ok(Grant { uids, expires })
}

async fn read(app: &App, auth: Actor, id: &str, h: &HeaderMap) -> Result<Value> {
    let denied = || Error(StatusCode::FORBIDDEN, "session_required");
    let Actor::Session(user) = auth else {
        return Err(denied());
    };
    let host = header(h, "host").ok_or_else(denied)?;
    if h.contains_key("authorization")
        || header(h, "x-dorack-ui") != Some("summary-keys")
        || header(h, "sec-fetch-site").is_some_and(|s| s != "same-origin")
        || header(h, "origin")
            .is_some_and(|s| s != format!("http://{host}") && s != format!("https://{host}"))
    {
        return Err(denied());
    }
    let id = Uuid::parse_str(id)
        .ok()
        .filter(|v| v.to_string() == id)
        .ok_or(Error(StatusCode::BAD_REQUEST, "invalid_request"))?;
    // The second lookup must see a revocation committed during the first.
    let mut tx = app
        .db
        .begin_with("BEGIN ISOLATION LEVEL READ COMMITTED")
        .await?;
    let grant = access(&mut tx, id, user).await?;
    let now = Utc::now().timestamp_millis();
    let rows: Vec<(Uuid, Value)> = sqlx::query_as(
        "SELECT uid,meta FROM inventory.nodes WHERE uid=ANY($1) AND archived_at IS NULL",
    )
    .bind(&grant.uids)
    .fetch_all(&mut *tx)
    .await?;
    let mut remaining: HashSet<_> = grant.uids.iter().copied().collect();
    let mut counts = json!({"ok":0,"warn":0,"err":0,"unknown":0,"maintenance":0,"unmonitored":0});
    for (uid, meta) in rows {
        if !remaining.remove(&uid) {
            return Err(unavailable());
        }
        let health = view::health(&meta, now);
        let state = if health["extraFailures"][0].is_string() {
            "err"
        } else {
            health["status"].as_str().ok_or_else(unavailable)?
        };
        counts[state] = json!(counts[state].as_u64().ok_or_else(unavailable)? + 1);
    }
    if !remaining.is_empty() || grant != access(&mut tx, id, user).await? {
        return Err(conflict());
    }
    tx.commit().await?;
    Ok(counts)
}
