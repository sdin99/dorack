# Local MCP comparison

This Windows experiment runs two stdio servers with the same synthetic data. It is outside the application workspace and deployment. Neither server takes a URL, reads credentials, opens a network connection or executes a tool on a host. Never register either mock as a live status source.

## Reproduction

From the repository root, use PowerShell 7, the Windows Rust MSVC toolchain and linker, Node 22 and pnpm. The reference run used rustc 1.100.1, Node 22.23.4 and pnpm 11.25.0 on x64. The build may need registry access for locked dependencies. It creates a temporary directory outside the checkout and removes it after the run. Package manager caches may persist.

~~~powershell
./scripts/mcp-lab/run.ps1
./scripts/mcp-lab/run.ps1 -Bench
~~~

Both runs build an optimized native executable and a type-checked minified CommonJS bundle. They copy the artifacts to separate empty directories, run the same client with a minimal child environment and empty PATH, replace the files while stopped, retest and remove them. The TypeScript directory includes the current Node executable. This exercises portable file replacement with the same build. It does not validate installer upgrades, platform signing, OS account isolation or a distributable runtime package.

## Contract

- The client tests both per-request version metadata with `server/discover` (2026-07-28) and the `initialize` handshake (2025-11-25). It logs the discovery list separately because the SDKs advertise different sets. The legacy handshake is exercised independently.
- Both SDKs serve only `get_status_summary({})`. The guards before the SDK restrict request size to 16 KiB including LF and check for duplicate JSON keys before any lossy conversion. They implement only the subset used by this experiment. Protocol metadata cannot select a target.
- A trusted list of eight synthetic subjects is represented by a constant. The fixture body must fit in 1 KiB, contain exactly six unsigned integer literals within the schema bounds and sum to eight. The output is rebuilt from counts. A failed read returns only the fixed tool error `Unavailable`.
- The default mode always uses the first fixture. With `DORACK_MOCK=suite`, eligible calls advance through the fixtures in order. Omitted fixture flags mean normal operation, and synthetic time is fixed at 1. Only the initial result and recovery fixture may succeed. The delayed fixture exceeds the 80 ms timeout. In `slow` mode a 250 ms read has a 500 ms deadline for cancellation and EOF checks.
- The client checks both content forms, rejected inputs, unavailable methods, policy failures, malformed upstream results, cancellation, EOF, oversized frames, stderr and unexpected stdout. Policy flags model decisions already made by an imaginary upstream. There is no authorization store, real audit, shared quota, revocation race handling or API integration here.

## Measurements

`-Bench` uses the same client, a warmed filesystem and the default fixture. Each of 30 fresh processes per language is timed from launch through discovery and the first successful tool response. Two persistent processes then receive ten warmups each and 200 sequential timed calls each. Order alternates on each round. Timings include local pipes and client protocol processing. Median averages the two central values for even samples. The 95th percentile uses nearest rank.

After the calls, five paired Windows process samples measure working set and private bytes with a 500 ms pause before each sample. File sizes are uncompressed bytes, with Node and the bundle reported separately. The mock timings exclude network, database, authorization, audit and model latency. They cannot predict live request latency.
