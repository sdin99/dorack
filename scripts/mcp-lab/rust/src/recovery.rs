//! Recovery-only fixture. No commands contain keys, certificates or request IDs.
//! Each worker has its own short-lived DB connection. The controller alone
//! survives a worker exit. Ending the process drops the one in-memory CA.
use super::{Authority, Client, Duration, Job, connect, record, sleep};

async fn worker(ca: &Authority, mode: &str) -> Option<(i32, i32, i32)> {
    let db = connect("mcp_signer").await?;
    if mode == "rollback" {
        db.batch_execute("BEGIN").await.ok()?;
    }
    let Some(row) = db
        .query_opt("SELECT * FROM signing.take()", &[])
        .await
        .ok()?
    else {
        return Some((0, 0, 0));
    };
    // Exit with the claim transaction open. Never sign an uncommitted claim.
    if mode == "rollback" {
        return Some((1, 0, 0));
    }
    let job = Job::from(row);
    if matches!(mode, "reserved" | "exit") {
        return Some((1, 0, 0));
    }
    if mode == "normal" {
        // Observe a committed reservation before the signing call begins.
        db.batch_execute("SELECT pg_advisory_xact_lock_shared(52435)")
            .await
            .ok()?;
    }
    let der = ca.issue(&job)?;
    match mode {
        "signed" => return Some((1, 1, 0)),
        "disconnect" => {
            // Coordinator terminates this connection inside the AFTER INSERT
            // trigger, before commit. A write error is not a reason to sign.
            record(&db, &job, &der).await.err()?;
            return Some((1, 1, 0));
        }
        "late" => {
            // Simulate a delayed copy of a response from a now-dead worker.
            drop(db);
            let late = connect("mcp_signer").await?;
            late.batch_execute("SELECT pg_advisory_xact_lock_shared(52433)")
                .await
                .ok()?;
            let err = record(&late, &job, &der).await.err()?;
            if err.code()?.code() != "P0001" {
                return None;
            }
            return Some((1, 1, 0));
        }
        "lost" => {
            // Submit COMMIT but drop the response future before the I/O task
            // gets the reply. A subsequent query drains the connection in
            // order. Only a separate reader may determine the outcome.
            db.batch_execute("BEGIN").await.ok()?;
            record(&db, &job, &der).await.ok()?;
            tokio::select! {
                biased;
                _ = db.batch_execute("COMMIT") => return None,
                _ = std::future::ready(()) => {}
            }
            db.batch_execute("SELECT 1").await.ok()?;
            return Some((1, 1, 0));
        }
        "normal" => {
            // Optional pause before acquiring any result locks.
            db.batch_execute("SELECT pg_advisory_xact_lock_shared(52434)")
                .await
                .ok()?;
        }
        "race" => (),
        _ => return None,
    }
    record(&db, &job, &der).await.ok()?;
    println!("ok: recorded device certificate");
    Some((1, 1, 1))
}

pub(super) async fn run(control: Client, ca: Authority) -> Option<()> {
    while !control
        .query_one("SELECT to_regclass('signing.trials') IS NOT NULL", &[])
        .await
        .ok()?
        .get::<_, bool>(0)
    {
        sleep(Duration::from_millis(15)).await;
    }
    loop {
        let trial = control
            .query_opt(
                "SELECT step,mode FROM signing.trials WHERE claims IS NULL ORDER BY step LIMIT 1",
                &[],
            )
            .await
            .ok()?;
        let Some(row) = trial else {
            sleep(Duration::from_millis(15)).await;
            continue;
        };
        let step: i32 = row.get(0);
        let mode: &str = row.get(1);
        let (mut claims, mut calls, mut replies) = if mode == "race" {
            let (left, right) = tokio::join!(worker(&ca, mode), worker(&ca, mode));
            let (a, b, c) = left?;
            let (x, y, z) = right?;
            (a + x, b + y, c + z)
        } else {
            worker(&ca, mode).await?
        };
        // An independent attempt after the worker disappears must find
        // nothing. The rolled-back claim is the sole exception.
        if !matches!(mode, "rollback" | "exit") {
            let (a, b, c) = worker(&ca, "normal").await?;
            claims += a;
            calls += b;
            replies += c;
        }
        control
            .execute(
                "UPDATE signing.trials SET claims=$2,calls=$3,replies=$4 WHERE step=$1",
                &[&step, &claims, &calls, &replies],
            )
            .await
            .ok()?;
        if mode == "exit" {
            return Some(());
        }
    }
}
