// -RecoveryOnly. Faults live exclusively in the disposable issuer project.
// Do not log original DER, payloads, cookies, or enrollment identifiers.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { inspect } from "./registration.mjs";
import { enqueue, acceptResult, recover } from "./issuance.mjs";

export async function runRecovery({admin,db,sql,prepared,certificate,until,mark,cookie,stop,open}) {
  assert.equal(process.env.MCP_RECOVERY_TEST,"1");
  for (const query of ["SELECT signing.abandon(gen_random_uuid())",
    "INSERT INTO signing.abandoned DEFAULT VALUES", "SELECT * FROM signing.trials",
    "UPDATE signing.reservations SET worker_pid = 0"]) {
    await assert.rejects(async () => db.execute(sql.raw(query)), e => (e.cause?.code ?? e.code)==="42501");
  }
  const queue = id => enqueue(id).then(status => assert.equal(status,"queued"));
  const status = id => recover(cookie,id);
  const abandon = async id => (await admin`SELECT signing.abandon(${id}) AS state`)[0].state;
  const interrupt = async pid => {
    const [cut] = await admin`SELECT pg_terminate_backend(${pid},2000) AS ok`;
    assert(cut.ok);
  };
  async function start(mode) {
    const [{step}] = await admin`INSERT INTO signing.trials(mode) VALUES(${mode}) RETURNING step`;
    return async (calls=1,replies=1,claims=1) => {
      const row = await until(async () => (await admin`SELECT claims,calls,replies FROM signing.trials
        WHERE step=${step} AND claims IS NOT NULL`)[0]);
      assert.deepEqual([row.claims,row.calls,row.replies],[claims,calls,replies]);
    };
  }
  const sign = async id => {
    await queue(id);
    await (await start("normal"))();
    return certificate(id);
  };
  async function check(id,reservations,stored,closed,issued) {
    const [r] = await admin`SELECT
      (SELECT count(*)::int FROM signing.reservations WHERE request_id=${id}) AS reservations,
      (SELECT count(*)::int FROM signing.results WHERE request_id=${id}) AS stored,
      (SELECT count(*)::int FROM signing.abandoned WHERE request_id=${id}) AS closed,
      (SELECT count(*)::int FROM enrollment.audit WHERE subject=${id} AND event='abandoned') AS invalidations,
      (SELECT count(*)::int FROM enrollment.audit WHERE subject=${id} AND event='issued') AS audits,
      (SELECT count(*)::int FROM enrollment.jobs WHERE request_id=${id} AND leaf IS NOT NULL) AS issued`;
    assert.deepEqual([r.reservations,r.stored,r.closed,r.invalidations,r.audits,r.issued],
      [reservations,stored,closed,closed,issued,issued]);
  }
  const exited = id => until(async () => (await admin`SELECT 1 FROM signing.reservations a
    WHERE request_id=${id} AND NOT EXISTS (SELECT FROM pg_stat_activity WHERE pid=a.worker_pid)`).length);
  const closed = async id => {
    assert.equal(await abandon(id),"abandoned");
    assert.equal(await inspect(cookie,id),"invalid");
    assert.equal(await status(id),"denied");
    assert.equal(await enqueue(id),"denied");
    assert.equal(await acceptResult(id),"denied");
    await check(id,1,0,1,0);
  };
  // Hold one advisory gate and observe actual waiters. No fixed delays.
  async function blocked(id,mode,key,callback) {
    let done;
    await admin.begin(async gate => {
      await gate`SELECT pg_advisory_xact_lock(${key}::bigint)`;
      await queue(id);
      done = await start(mode);
      const waiting = await until(async () => {
        const rows = await admin`SELECT l.pid FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid
          WHERE l.locktype='advisory' AND l.objid=${key} AND NOT l.granted AND a.usename='mcp_signer'`;
        return rows.length === (mode==="race" ? 2 : 1) && rows;
      });
      await callback(waiting);
    });
    return done;
  }
  async function failAudit(event,callback) {
    assert(["issued","abandoned"].includes(event));
    await admin.unsafe("ALTER TABLE enrollment.audit ADD CONSTRAINT reject_audit CHECK (event <> '"+event+"') NOT VALID");
    try { await callback(); }
    finally { await admin`ALTER TABLE enrollment.audit DROP CONSTRAINT reject_audit`; }
  }
  mark("B4-01 rollback before reservation commit, no handoff extension");
  await prepared(async id => {
    assert.equal(await status(id),"unqueued");
    await queue(id);
    await (await start("rollback"))(0,0);
    await check(id,0,0,0,0);
    assert.equal(await status(id),"queued");
    await (await start("normal"))();
    assert.equal(await status(id),"issued");
    await check(id,1,1,0,1);
  });
  await prepared(async id => {
    await queue(id);
    await admin`UPDATE signing.queue SET until_at=now() WHERE request_id=${id}`;
    await (await start("normal"))(0,0,0);
    assert.equal(await status(id),"expired");
    assert.equal(await enqueue(id),"denied");
    await check(id,0,0,0,0);
  });
  mark("B4-02 two Rust claimants, two acceptance attempts, one audit");
  await prepared(async id => {
    const done = await blocked(id,"race",52431,async () => {
      assert.equal(await status(id),"queued");
      await check(id,0,0,0,0);
    });
    await done();
    assert.deepEqual((await Promise.all([acceptResult(id),acceptResult(id)])).sort(),["denied","issued"]);
    assert.equal(await status(id),"issued");
    await check(id,1,1,0,1);
  });
  mark("B4-03 worker exit before signing, abort and replay abandonment audit");
  await prepared(async id => {
    await queue(id);
    await (await start("reserved"))(0,0);
    await exited(id);
    await failAudit("abandoned",async () => {
      await assert.rejects(abandon(id),{code:"23514"});
      await check(id,1,0,0,0);
      assert.equal(await status(id),"reserved");
    });
    await abandon(id); // Discard the acknowledgement.
    await closed(id);
  });
  mark("B4-04 worker exit after signing, before store and during commit");
  await prepared(async id => {
    await queue(id);
    await (await start("signed"))(1,0);
    await exited(id);
    assert.equal(await status(id),"reserved");
    await closed(id);
  });
  await prepared(async id => {
    const done = await blocked(id,"disconnect",52432,async ([{pid}]) => interrupt(pid));
    await done(1,0);
    await exited(id);
    await closed(id);
  });
  await prepared(async id => {
    const done = await blocked(id,"late",52433,async () => {
      await exited(id);
      await closed(id);
    });
    await done(1,0);
    await check(id,1,0,1,0);
  });
  mark("B4-05 ledger unavailable, active worker, store beats abandonment");
  await prepared(async id => {
    let competing;
    const done = await blocked(id,"normal",52432,async () => {
      // Hold a real write open while the reader loses ledger access.
      await admin`REVOKE SELECT ON signing.results FROM registration_app`;
      try { assert.equal(await status(id),"unknown"); }
      finally { await admin`GRANT SELECT ON signing.results TO registration_app`; }
      assert.equal(await status(id),"reserved");
      competing = abandon(id);
      await until(async () => (await admin`SELECT 1 FROM pg_stat_activity WHERE usename='lab'
        AND wait_event_type='Lock' AND query LIKE 'SELECT signing.abandon%'`).length);
    });
    await done();
    assert.equal(await competing,"stored");
    assert.equal(await status(id),"issued");
    await check(id,1,1,0,1);
  });
  mark("B4-06 stored DER survives lost reply, no new signature or deadline");
  await prepared(async id => {
    await queue(id);
    await (await start("lost"))(1,0);
    const original = await certificate(id);
    await admin`UPDATE signing.queue SET until_at=now() WHERE request_id=${id}`;
    assert.equal(await recover("wrong-session",id),"denied");
    assert.equal(await status(randomUUID()),"denied");
    await admin.begin(async tx => {
      await tx`LOCK TABLE signing.results IN ACCESS EXCLUSIVE MODE`;
      const pending = status(id);
      const reader = await until(async () => (await admin`SELECT pid FROM pg_stat_activity
        WHERE usename='registration_app' AND wait_event_type='Lock'
        AND query LIKE '%JOIN signing.results%'`)[0]);
      await interrupt(reader.pid);
      assert.equal(await pending,"unknown");
    });
    await check(id,1,1,0,0);
    assert.deepEqual(await Promise.all([status(id),status(id)]),["issued","issued"]);
    const restored = await certificate(id);
    assert(original.der.equals(restored.der));
    assert.equal(original.leaf,restored.leaf);
    await check(id,1,1,0,1);
  });
  mark("B4-07 audit rollback, reverify the same stored bytes");
  await prepared(async id => {
    const original = await sign(id);
    await failAudit("issued",async () => {
      assert.equal(await status(id),"unknown");
      await check(id,1,1,0,0);
    });
    assert.equal(await status(id),"issued");
    assert(original.der.equals((await certificate(id)).der));
    await check(id,1,1,0,1);
  });
  mark("B4-08 lost final confirmation, repeat status only");
  const issued = await prepared(async id => {
    await sign(id);
    await acceptResult(id); // Consumer lost the response, not the commit.
    await check(id,1,1,0,1);
    assert.deepEqual(await Promise.all([status(id),status(id)]),["issued","issued"]);
    await check(id,1,1,0,1);
  });
  mark("B4-09 stop before signing or storing, changed approval, no revival");
  // The signer's claim may already be irrevocable. Even a late original
  // must remain ineligible for acceptance after a stop and unlock.
  for (const gate of [52435,52434]) await prepared(async id => {
    const done = await blocked(id,"normal",gate,async () => {
      await check(id,1,0,0,0);
      assert.equal(await abandon(id),"waiting");
      await stop(admin);
      assert.equal(await status(id),"denied");
    });
    await done();
    await open();
    assert.equal(await status(id),"denied");
    assert.equal(await status(issued),"denied");
    await check(id,1,1,0,0);
  });
  await prepared(async (id,v,uid) => {
    await sign(id);
    await admin`UPDATE inventory.nodes SET archived_at=clock_timestamp() WHERE uid=${uid}`;
    assert.equal(await status(id),"denied");
    await check(id,1,1,0,0);
  });
  mark("B4-10 end the ephemeral CA process, never replace its root");
  await prepared(async id => {
    await queue(id);
    await (await start("exit"))(0,0);
    await until(async () => !(await admin`SELECT 1 FROM pg_stat_activity WHERE usename='mcp_signer'`).length);
    await closed(id);
  });
  const [totals] = await admin`SELECT
    (SELECT sum(calls)::int FROM signing.trials) AS calls,
    (SELECT count(*)::int FROM signing.results) AS stored,
    (SELECT count(*)::int FROM signing.abandoned) AS abandoned,
    (SELECT count(*)::int FROM enrollment.audit WHERE event='issued') AS issued,
    (SELECT count(*)::int FROM auth.mcp_connections) AS grants,
    (SELECT count(*)::int FROM auth.mcp_sessions) AS sessions,
    (SELECT count(*)::int FROM auth.mcp_reads WHERE reason='ok') AS reads`;
  assert.deepEqual({...totals},{calls:12,stored:9,abandoned:5,issued:6,grants:0,sessions:0,reads:0});
  console.log("ok: B4-01..10, 12 signing calls, 9 originals, 5 abandoned, 6 issued, no grants/sessions/reads");
}
