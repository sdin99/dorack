use serde::Deserialize;
use serde_json::Value;
use std::{
    sync::atomic::{AtomicUsize, Ordering},
    time::Duration,
};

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
        if self.audit == Some(false) {
            return None;
        }
        super::rpc::summary(body.as_bytes(), 8)
    }
}

pub struct Backend {
    fixtures: Vec<Fixture>,
    mode: String,
    next: AtomicUsize,
}

impl Backend {
    pub const NAME: &str = "dorack-mock";

    pub fn load() -> Option<Self> {
        Some(Self {
            fixtures: serde_json::from_str(include_str!("../../fixtures.json")).ok()?,
            mode: std::env::var("DORACK_MOCK").unwrap_or_default(),
            next: AtomicUsize::new(0),
        })
    }

    pub fn timeout(&self) -> Duration {
        Duration::from_millis(if self.mode == "slow" { 500 } else { 80 })
    }

    pub async fn read(&self) -> Option<Value> {
        let i = if self.mode == "suite" {
            self.next.fetch_add(1, Ordering::Relaxed)
        } else {
            0
        };
        self.fixtures.get(i)?.read(self.mode == "slow").await
    }
}
