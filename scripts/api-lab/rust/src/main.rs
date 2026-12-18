//! Comparison harness only. Fixed disposable DB, loopback, no background jobs.
mod preview;
mod view;
mod write;

use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, patch},
};
use chrono::{NaiveDateTime, Utc};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{
    PgPool,
    postgres::{PgConnectOptions, PgPoolOptions, PgSslMode},
    types::Uuid,
};
use std::{
    env,
    io::BufRead,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
};

#[derive(Clone)]
struct App {
    db: PgPool,
    secret: String,
    events: Arc<AtomicU64>,
}

#[derive(Debug)]
struct Error(StatusCode, &'static str);
type Result<T> = std::result::Result<T, Error>;
impl From<sqlx::Error> for Error {
    fn from(_: sqlx::Error) -> Self {
        Self(StatusCode::INTERNAL_SERVER_ERROR, "unavailable")
    }
}
impl IntoResponse for Error {
    fn into_response(self) -> Response {
        let mut body = json!({"error":self.1});
        if self.1 == "this API key is read-only" {
            body["scope"] = json!("read");
        }
        (self.0, Json(body)).into_response()
    }
}
fn header<'a>(headers: &'a HeaderMap, key: &str) -> Option<&'a str> {
    headers.get(key)?.to_str().ok()
}
fn sha(bytes: impl AsRef<[u8]>) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

enum Actor {
    Session(Uuid),
    Key(String, bool),
}
impl App {
    async fn authenticate(&self, h: &HeaderMap) -> Result<Actor> {
        let denied = || Error(StatusCode::UNAUTHORIZED, "unauthorized");
        if let Some(raw) = header(h, "authorization").and_then(|v| v.strip_prefix("Bearer ")) {
            let raw = raw.trim();
            if !(raw.starts_with("sorack_key_") || raw.starts_with("sorack_pat_")) {
                return Err(denied());
            }
            let (id, name, scope): (Uuid, String, String) =
                sqlx::query_as("SELECT id,name,scope FROM auth.api_tokens WHERE token_hash=$1")
                    .bind(sha(format!("{raw}{}", self.secret)))
                    .fetch_optional(&self.db)
                    .await?
                    .ok_or_else(denied)?;
            let db = self.db.clone();
            tokio::spawn(async move {
                let _ = sqlx::query("UPDATE auth.api_tokens SET last_used_at=now() WHERE id=$1")
                    .bind(id)
                    .execute(&db)
                    .await;
            });
            return Ok(Actor::Key(name, scope == "write"));
        }
        let cookie = header(h, "cookie")
            .and_then(|v| {
                v.split(';')
                    .find_map(|s| s.trim().strip_prefix("sorack_session="))
            })
            .ok_or_else(denied)?;
        let (id, user, expires): (Uuid, Uuid, NaiveDateTime) =
            sqlx::query_as("SELECT id,user_id,expires_at FROM auth.sessions WHERE token_hash=$1")
                .bind(sha(format!("{cookie}{}", self.secret)))
                .fetch_optional(&self.db)
                .await?
                .ok_or_else(denied)?;
        if expires.and_utc().timestamp_millis() < Utc::now().timestamp_millis()
            || sqlx::query("SELECT id,username FROM auth.users WHERE id=$1")
                .bind(user)
                .fetch_optional(&self.db)
                .await?
                .is_none()
        {
            sqlx::query("DELETE FROM auth.sessions WHERE id=$1")
                .bind(id)
                .execute(&self.db)
                .await?;
            return Err(denied());
        }
        Ok(Actor::Session(user))
    }
}

async fn inventory(State(app): State<App>, headers: HeaderMap) -> Result<Json<Value>> {
    app.authenticate(&headers).await?;
    view::inventory(&app.db).await.map(Json)
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    if start().await.is_err() {
        std::process::exit(1)
    }
}
async fn start() -> std::result::Result<(), Box<dyn std::error::Error>> {
    for (key, expected) in [
        ("LAB_DISPOSABLE", "local-only"),
        ("POSTGRES_HOST", "db"),
        ("POSTGRES_DB", "api_lab_test"),
        ("POSTGRES_USERNAME", "api_lab"),
        ("SORACK_SUMMARY_API_ENABLED", "false"),
        ("SORACK_COOKIE_SECURE", "false"),
        ("SORACK_HEALTH_ENABLED", "true"),
        ("SORACK_HEALTH_INTERVAL_MS", "300000"),
    ] {
        if env::var(key)? != expected {
            return Err("invalid lab configuration".into());
        }
    }
    let options = PgConnectOptions::new()
        .host("db")
        .port(5432)
        .username("api_lab")
        .database("api_lab_test")
        .password(&env::var("POSTGRES_PASSWORD")?)
        .ssl_mode(PgSslMode::Disable)
        .statement_cache_capacity(0);
    let db = PgPoolOptions::new()
        .max_connections(10)
        .connect_with(options)
        .await?;
    let events = Arc::new(AtomicU64::new(0));
    let state = App {
        db,
        secret: env::var("SORACK_AUTH_SECRET")?,
        events: events.clone(),
    };
    let router = Router::new()
        .route("/api/inventory", get(inventory))
        .route("/api/summary-keys/{id}/preview", get(preview::handler))
        .route("/api/nodes/{id}", patch(write::handler))
        .with_state(state);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:3002").await?;
    // Only the local test driver can read the post-commit counter.
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines() {
            if line.as_deref().ok() != Some("sample") {
                break;
            }
            println!("{}", json!({"events":events.load(Ordering::SeqCst)}));
        }
        std::process::exit(0)
    });
    println!("ready");
    axum::serve(listener, router).await?;
    Ok(())
}
