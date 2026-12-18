# Local MCP comparison

This Windows experiment runs two stdio servers with the same synthetic data. It is outside the application workspace and deployment. Neither server takes a URL, reads credentials, opens a network connection or executes a tool on a host. Never register either mock as a live status source.

## Reproduction

From the repository root, use PowerShell 7, the Windows Rust MSVC toolchain and linker, Node 22 and pnpm. The reference run used rustc 1.100.1, Node 22.23.4 and pnpm 11.25.0 on x64. The build may need registry access for locked dependencies. It creates a temporary directory outside the checkout and removes it after the run. Package manager caches may persist.

~~~powershell
./scripts/mcp-lab/run.ps1
./scripts/mcp-lab/run.ps1 -Bench
~~~

Both runs build an optimized native executable and a type-checked minified CommonJS bundle. They copy the artifacts to separate empty directories, run the same client with a minimal child environment and empty PATH, replace the files while stopped, retest and remove them. The TypeScript directory includes the current Node executable. This exercises portable file replacement with the same build. It does not validate installer upgrades, platform signing, OS account isolation or a distributable runtime package.

## Server permission tests

Run from the repository root with PowerShell 7 and Docker Compose on a Linux engine.

~~~powershell
./scripts/mcp-lab/permissions.ps1
~~~

This separate suite builds the app, starts a fresh PostgreSQL database on tmpfs, runs the existing summary, key and external-read checks and then exercises the internal MCP functions. Use `-RegressionOnly` to run just the existing checks. The Compose project has an internal network and no published ports. The test temporarily locks and renames tables, installs a failing constraint and creates synthetic grants. Only use the disposable project created by the script. Normal exit removes the containers, network and volumes.

There is no MCP listener, client certificate verification, public registration or session issuance in this step. The fixture inserts synthetic peer digests and short sessions. Two reader processes call the same compiled server code without enabling the external summary transport. The management test uses the existing 04 endpoints on loopback. The stdio experiments below remain disconnected.

- Every global pause advances the stop generation in PostgreSQL, including a repeated pause. The existing pause bit gates 04 recovery. A reviewed 04 resume leaves the generation unchanged. MCP recovery only updates the reviewed connection and invalidates its previous sessions. Never enable MCP on a mixed-version installation.
- An MCP read reserves one of six attempts per connection in a rolling minute before aggregation. Reservation survives a failed decision. Each successful decision commits its audit and last-use time together after rechecking the generation, session and grant. The success record describes permission to release the result, not receipt by the client.
- The future transport must authenticate the peer from the TLS socket, enforce its own endpoint, request format, ingress limits and cancellation, and never take a peer digest from tool arguments or headers. A management adapter must authenticate the session and enforce the same browser protections as summary-key administration before calling the internal controls.

## Contract

- The client tests both per-request version metadata with `server/discover` (2026-07-28) and the `initialize` handshake (2025-11-25). It logs the discovery list separately because the SDKs advertise different sets. The legacy handshake is exercised independently.
- Both SDKs serve only `get_status_summary({})`. The guards before the SDK restrict request size to 16 KiB including LF and check for duplicate JSON keys before any lossy conversion. They implement only the subset used by this experiment. Protocol metadata cannot select a target.
- A trusted list of eight synthetic subjects is represented by a constant. The fixture body must fit in 1 KiB, contain exactly six unsigned integer literals within the schema bounds and sum to eight. The output is rebuilt from counts. A failed read returns only the fixed tool error `Unavailable`.
- The default mode always uses the first fixture. With `DORACK_MOCK=suite`, eligible calls advance through the fixtures in order. Omitted fixture flags mean normal operation, and synthetic time is fixed at 1. Only the initial result and recovery fixture may succeed. The delayed fixture exceeds the 80 ms timeout. In `slow` mode a 250 ms read has a 500 ms deadline for cancellation and EOF checks.
- The client checks both content forms, rejected inputs, unavailable methods, policy failures, malformed upstream results, cancellation, EOF, oversized frames, stderr and unexpected stdout. Policy flags model decisions already made by an imaginary upstream. There is no authorization store, real audit, shared quota, revocation race handling or API integration here.

## Measurements

`-Bench` uses the same client, a warmed filesystem and the default fixture. Each of 30 fresh processes per language is timed from launch through discovery and the first successful tool response. Two persistent processes then receive ten warmups each and 200 sequential timed calls each. Order alternates on each round. Timings include local pipes and client protocol processing. Median averages the two central values for even samples. The 95th percentile uses nearest rank.

After the calls, five paired Windows process samples measure working set and private bytes with a 500 ms pause before each sample. File sizes are uncompressed bytes, with Node and the bundle reported separately. The mock timings exclude network, database, authorization, audit and model latency. They cannot predict live request latency.
