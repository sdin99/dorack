# Management API baseline

This lab runs the compiled TypeScript management handlers from the checkout against disposable PostgreSQL 17. It does not modify the application image definition or start the product stack. Run from the repository root with PowerShell 7.4+ and Docker Compose on a Linux engine.

~~~powershell
./scripts/api-lab/run.ps1 -Mode Check
./scripts/api-lab/run.ps1 -Mode Compare
./scripts/api-lab/run.ps1 -Mode Smoke
./scripts/api-lab/run.ps1 -Mode Full -Parallel 4
./scripts/api-lab/run.ps1 -Mode Full -Parallel 4 -Case eight -Rate 8
~~~

- **Check** exercises the HTTP and database contracts for both data sizes. Run this first.
- **Compare** runs those checks against each implementation, then tests both against the same database. Docker builds the Rust executable with the locked dependency graph. The first build needs registry access. The test and final compile steps run offline.
- **Smoke** uses short windows to check all paths. Discard these measurements.
- **Full** runs one baseline pass for each of 16 conditions. With four concurrent lanes allow about eight minutes plus build time. The default runs lanes consecutively. Use the same concurrency and CPU allocation for comparisons.

Use `-Case` to repeat just one workload at both sizes and concurrency caps. Supply `-Rate` to skip the pilot and schedule a fixed number of requests per second in every lane. Report such runs separately. A backlog or increasing delay during a measured window indicates that the pilot rate may be unsustainable.

The script builds the existing Dockerfile under a lab-only image tag. A lane gets a unique internal Compose network, no published ports, a fresh database on tmpfs, two logical CPUs for the server and load client together, and one for PostgreSQL. Parallelism of 1, 2 or 4 requires at least 3, 6 or 12 logical CPUs respectively. CPU sets restrict placement without reserving cores. Each database must be empty on startup. The harness resets **only these disposable tables** between cases. Do not point it at a persistent volume or reuse an application database. Normal exit removes each project and its volumes. The image and build cache may remain.

## Scope

The child process binds to loopback and admits three routes. It loads the existing authentication and write guards, session lookup and route code. The fixture uses synthetic accounts, random per-run secrets and a local preview row without external access. No real key, network target, external summary endpoint, collector, Git worker, file watcher or public listener is needed. The health policy interval is five minutes so fresh readings stay valid for a whole case. HTTP logging, the full middleware stack, static files and background tasks are outside the measurement.

Each size uses 100 or 1,000 active virtual machines, another 10% archived and two dependency edges per active node. The same eight-node pattern includes healthy, warning, failing, stale, unmonitored and maintenance states, plus a node with two failing secondary probes.

| Case | What the client requests |
| --- | --- |
| inventory | Fetch the complete inventory. Drain the body and count bytes without timing client-side JSON parsing. |
| eight | Preview a fixed set of eight authorized nodes. |
| all | Preview all active nodes. |
| patch | Edit one tag per request with a fresh idempotency key and the last committed strong edit guard. Workers use distinct rows. |

Contract checks include consistent inventory reads during archive, a revocation committed during a preview, denials and missing grants, two concurrent edits, five identical retries, a forced receipt insertion failure, rollback, replay and post-commit event counts. The contract pins synthetic edit and request digests for compatibility.

## Rust compatibility checks

The Compose override in `compare.yaml` adds the Rust executable to a separate test image. The Node harness owns migrations, fixture creation and the HTTP client. Axum and Hono listen on separate loopback ports in that container. They share the synthetic session and database in the paired checks. No host port is published. Only the comparison mode uses Rust. Smoke and Full still exercise TypeScript.

The comparison sorts top-level inventory arrays by ID before comparing decoded JSON. It also checks selected HTTP statuses and cache headers, both directions of lost-response replay and recovery after transaction failure, concurrent requests with shared and distinct idempotency keys, and updated observations between retries. One event is expected per committed edit across both processes. The TypeScript observer listens to the event bus. The Rust harness increments a local counter after commit. This does not exercise SSE delivery.

Scope is limited to the synthetic VM inventory, its existing-key administrator preview and tag-only edits. The fixture policy has a five-minute sweep, no configured PostgreSQL probe targets and no external access. Other node kinds, arbitrary metadata edits, production authentication configuration, streaming, deployment and performance parity are outside these checks.

## Reading a full run

Each case runs a closed-loop pilot with three seconds of warmup and seven seconds of sampling. The new measurement process uses reset data and an arrival rate of 70% of pilot throughput, rounded down to at least one request per second. It warms for 30 seconds and measures for 60. The cap of 1 or 8 is an upper bound on outstanding requests. Requests are evenly scheduled. Delays include waiting for a worker and continue until the HTTP body is consumed. A transport error, deadline failure or unexpected status invalidates the run.

The output includes version lines, pilot lines and one JSON result with `n` per completed condition. Latencies are milliseconds from scheduled start. The median averages the middle pair for even samples and percentiles use nearest rank. `rps` is achieved throughput under the offered rate. It is not a capacity estimate. Keep the rate for each case fixed in follow-up comparisons.

- `cpuMsPer1000` is child process CPU time per thousand successful calls. `idleMiB` is a pre-load RSS sample after setup. `peakSampleMiB` is the largest RSS sample during measurement, including the final reading. Neither includes the load client or PostgreSQL.
- `sqlCalls` and `sqlMs` are per-request means from pg_stat_statements after warmup, including transaction commands and excluding stats queries. SQL time excludes transport and client processing. Do not subtract it from an HTTP percentile.
- `samples` counts periodic observations at a nominal 200 ms interval. `lockWaitSamples` sums waiting database sessions across those snapshots. A zero count cannot rule out short waits. `changes` counts committed inventory events during the timed phase.

The shared host, in-memory database, small synthetic metadata, scheduled rates and single pass limit generalization. Compare with paired, alternating runs under identical conditions before making a migration decision.
