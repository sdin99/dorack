# Management API comparison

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

Use `-Case` to repeat just one workload at both sizes and concurrency caps. In Smoke and Full, supply `-Rate` to skip the pilot and schedule a fixed number of requests per second in every lane. Report such runs separately. A backlog or increasing delay during a measured window indicates that the pilot rate may be unsustainable.

The script builds the existing Dockerfile under a lab-only image tag. A lane gets a unique internal Compose network, no published ports and a fresh database on tmpfs. For the modes above, two logical CPUs serve the API and client together, and one serves PostgreSQL. Parallelism of 1, 2 or 4 requires at least 3, 6 or 12 logical CPUs respectively. CPU sets restrict placement without reserving cores. Each database must be empty on startup. The harness resets **only these disposable tables** between cases. Do not point it at a persistent volume or reuse an application database. Normal exit removes each project and its volumes. The images and build cache may remain.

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

The Compose override in `compare.yaml` adds the Rust executable to a separate test image. The Node harness owns migrations, fixture creation and the HTTP client. Axum and Hono listen on separate loopback ports in that container. They share the synthetic session and database in the compatibility checks. No host port is published. Smoke and Full still exercise TypeScript.

The comparison sorts top-level inventory arrays by ID before comparing decoded JSON. It also checks selected HTTP statuses and cache headers, both directions of lost-response replay and recovery after transaction failure, concurrent requests with shared and distinct idempotency keys, and updated observations between retries. One event is expected per committed edit across both processes. The TypeScript observer listens to the event bus. The Rust harness increments a local counter after commit. This does not exercise SSE delivery.

Scope is limited to the synthetic VM inventory, its existing-key administrator preview and tag-only edits. The fixture policy has a five-minute sweep, no configured PostgreSQL probe targets and no external access. Other node kinds, arbitrary metadata edits, production authentication configuration, streaming, deployment and performance parity are outside these checks.

## Paired measurements

~~~powershell
./scripts/api-lab/run.ps1 -Mode Trial -Case all -Parallel 4
$results = Join-Path ([IO.Path]::GetTempPath()) ("api-lab-" + [guid]::NewGuid())
./scripts/api-lab/run.ps1 -Mode Paired -Parallel 4 -ResultDir $results
node scripts/api-lab/summarize.mjs $results
node --test scripts/api-lab/summarize.test.mjs
./scripts/api-lab/run.ps1 -Mode Package
~~~

Trial checks the driver with short windows. Paired covers all 16 conditions unless a single case is selected. Use a new result directory for each run. The summary requires the complete matrix with five pairs per condition. Each isolated project pins its server, client and database to one shared logical CPU. The runner schedules batches of 1, 2, 4, 8 or 16 projects with distinct CPU numbers. Each batch needs about 17 minutes plus build time. A run with 16 projects needs at least 16 logical CPUs, sufficient available memory and Docker network capacity. Other host workloads and sibling CPUs can still interfere.

For each condition, both implementations must sustain the same pilot rate after five seconds of warmup. The 20-second pilot checks that achieved throughput is at least 98% of target and p95 client dispatch delay is less than one arrival interval. Initial rates are 2 requests per second for 1,000-node inventory and whole-group previews, and 5 for other workloads. Use `-Rate` to specify an alternative starting rate. If necessary the driver halves the rate for both and repeats the pilot. Paired mode then fixes it for all ten runs. A failed pilot at one request per second aborts the condition.

Only one implementation runs per database at a time. Fresh processes alternate first position in each pair. Data, receipts and sessions are reset before every process. A request uses a new HTTP/1.1 loopback connection to avoid different idle socket lifetimes. A failed transport or unexpected HTTP status invalidates that condition. The client does not retry. Keep partial data separate from completed runs.

Both servers use the same 30-second warmup and 60-second measurement window. The parent reads the server PID's Linux user and system ticks using `getconf CLK_TCK` and samples VmRSS at approximately 200 ms intervals. RSS includes shared pages and is approximate. `queueP95` measures dispatch delay from the scheduled start. The full latency also includes this delay. A summary flags a backlog using the pilot criteria and keeps those measurements visible.

For each metric the summary shows the median of five run-level statistics. Paired gains are computed within each pair as 100 × (1 − Rust / TypeScript). The median gain can differ from the ratio of medians. Positive gain means a reduction. Threshold counts use 30% for CPU or sampled peak RSS and 20% for p95 latency. Individual p95 regressions above 10% are counted separately. This is a fixed-load comparison. It does not measure saturation throughput.

Package runs the compatibility suite again against an isolated minified TypeScript bundle built from the existing compiled handlers. It prints the size of that bundle with its notices, the Node executable and the Rust executable in bytes. The bundle is for sizing only. Paired measurements use the original compiled modules. These sizes exclude common OS libraries, web assets, the database, the test harness and the rest of the distribution. The Rust implementation covers fewer product features than the compiled route modules.

## Reading a full run

Each case runs a closed-loop pilot with three seconds of warmup and seven seconds of sampling. The new measurement process uses reset data and an arrival rate of 70% of pilot throughput, rounded down to at least one request per second. It warms for 30 seconds and measures for 60. The cap of 1 or 8 is an upper bound on outstanding requests. Requests are evenly scheduled. Delays include waiting for a worker and continue until the HTTP body is consumed. A transport error, deadline failure or unexpected status invalidates the run.

The output includes version lines, pilot lines and one JSON result with `n` per completed condition. Latencies are milliseconds from scheduled start. The median averages the middle pair for even samples and percentiles use nearest rank. `rps` is achieved throughput under the offered rate. It is not a capacity estimate. Keep the rate for each case fixed in follow-up comparisons.

- `cpuMsPer1000` is child process CPU time per thousand successful calls. `idleMiB` is a pre-load RSS sample after setup. `peakSampleMiB` is the largest RSS sample during measurement, including the final reading. Neither includes the load client or PostgreSQL.
- `sqlCalls` and `sqlMs` are per-request means from pg_stat_statements after warmup, including transaction commands and excluding stats queries. SQL time excludes transport and client processing. Do not subtract it from an HTTP percentile.
- `samples` counts periodic observations at a nominal 200 ms interval. `lockWaitSamples` sums waiting database sessions across those snapshots. A zero count cannot rule out short waits. `changes` counts committed inventory events during the timed phase.

The shared host, in-memory database, small synthetic metadata, scheduled rates and single pass limit generalization. Compare with paired, alternating runs under identical conditions before making a migration decision.
