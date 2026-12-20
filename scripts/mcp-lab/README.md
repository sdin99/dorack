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

The internal tests insert synthetic peer digests and short sessions. A second suite tests the compiled HTTPS transport with real temporary certificates and Node clients. Neither test enables an MCP listener in the application. The lab starts its own loopback listeners on ephemeral ports. No host certificate store is modified. The stdio experiments below remain disconnected.

- Every global pause advances the stop generation in PostgreSQL, including a repeated pause. The existing pause bit gates 04 recovery. A reviewed 04 resume leaves the generation unchanged. MCP recovery only updates the reviewed connection and invalidates its previous sessions. Never enable MCP on a mixed-version installation.
- An MCP read reserves one of six attempts per connection in a rolling minute before aggregation. Reservation survives a failed decision. Each successful decision commits its audit and last-use time together after rechecking the generation, session and grant. The success record describes permission to release the result, not receipt by the client.
- The lab uses a dedicated directly signing client CA, TLS 1.3, a fixed DNS name, HTTP/1.1 and one request per fresh connection. Requests on resumed TLS sessions are rejected. Replacing the server identity or trust root closes the listener and outstanding connections before starting another instance. There is no live reload or public registration.
- `POST /internal/mcp/v1/session` accepts an authenticated client certificate and an empty body. The server matches the SHA-256 digests of both the SPKI DER and the entire leaf DER from the verified socket against the activated connection. It also checks the issuer, approved targets, version and stop generation. It returns an opaque token, remaining milliseconds, approved count, revision and generation. The lifetime is at most five minutes and cannot exceed remaining certificate or grant validity. The session digest includes the exact leaf certificate. The lab limits successful issuance to 12 sessions per connection in a rolling minute across replicas, separately from the read quota.
- `GET /internal/mcp/v1/status-summary` also requires the bearer token. It returns the six counts only after the shared decision commits. Neither path accepts a query, caller-selected targets, cookies or forwarded identity headers. Neither exists on the management or 04 listener. The management server explicitly reserves the namespace to prevent SPA fallback.
- The runner creates temporary credentials in PowerShell and passes test material over stdin. Signing keys stay in the generator. The test also starts the existing 04 listener with temporary files on container tmpfs. Allow about 40 seconds for the real client certificate expiry check in addition to build and regression time. Never pipe credentials to a log or use real certificates with these scripts.

## Exact certificate checks (05-A4-2a)

The lab installs `leaf-pin.sql` only on disposable databases. This column
is required by the internal MCP code and absent from product migrations.
Keep the transport unmounted. Missing pins deny issuance, reads and resume.
Old rows cannot learn a certificate on first use. Rotation requires a new
key and approval. Pinning cannot distinguish copies of the same certificate
and private key.

P1 tests two listeners with a second valid certificate for the same key.
Neither a new session nor a replay may change successful reads, last use
or quota. P2 approves that second certificate in another fresh database
in the same disposable project and verifies the reverse decision.
The reader suite also creates a pre-fix session whose digest matches the
wrong certificate, so token binding alone cannot make the test pass.

## Isolated registration decisions

~~~powershell
./scripts/mcp-lab/permissions.ps1 -RegistrationOnly
~~~

Run this suite separately on a fresh project. It starts no HTTP or MCP listener.
The test applies the compiled application migrations, then installs
`leaf-pin.sql` and `registration.sql` on the disposable database only. The prototype and its
triggers are absent from the product image and migration directory.

- Registration starts locked. An explicit reviewed unlock only admits fresh
  requests. Every 04 stop advances the existing stop generation and locks
  registration in the same write, including repeated stops.
- A short code claims one pending device request for an authenticated admin
  session. Each tab gets its own opaque review. Approval consumes the review
  and the request, writes an audit record and queues a single job atomically.
  The original ten-minute deadline covers completion too.
- The test locks active inventory and per-UID versions in stable order.
  Membership and overlapping grants affect those versions, including inserts
  by a different writer. Status counts are checked again at approval. Normal
  health changes after approval do not expand the fixed scope.
- The fake issuer writes a separate ledger transaction with one random leaf
  digest per request and approved scope. A lost reply can be reconciled without
  a second grant. Completion rechecks the request, session, scope and stop
  state, locks the matching ledger entry and persists its exact leaf digest
  in the same transaction as the activation audit.
- Two worker processes and PostgreSQL lock barriers exercise duplicate decisions,
  overlapping key issuance, audit delays, expiry and emergency stops. Failure
  output omits parameter values. No live key material or credentials are needed.

Device proof, step-up authentication and signing are simulated. This suite
does not implement enrollment endpoints, global request throttling, a real
certificate issuer or OS key storage.
The separate transport suite exercises the existing temporary certificate path.

## Device key proof (05-A4-2b-1)

~~~powershell
./scripts/mcp-lab/permissions.ps1 -ProofOnly
~~~

Use a fresh disposable project. This option builds the separate Linux
`dorack-proof` binary with locked dependencies. Its device mode creates
a P-256 key and one PKCS#10 request in memory. It checks the supplied
server root and fixed hostname over loopback TLS 1.3. Bootstrap and the
receipt use a private Unix socket. The device keeps the key until the
approval test ends, then drops it without exporting it. The separate
verifier mode receives only CSR bytes and emits verified public SPKI DER
to a bounded server pipe.

The v1 request has an empty subject and attributes. Re-encode the exact
allowed DER profile and verify its signature before using the key. The
second ECDSA/SHA-256 signature covers ASCII `dorack/enroll/v1`, installation
and request UUIDs (16 bytes each, network order), SHA-256 of the original
CSR DER and a 32-byte challenge. The server reconstructs the message.
It stores the challenge digest, charges up to five verification attempts,
and commits consumption and code creation together. Test limits are eight
pending challenges and twenty starts per rolling minute. The 60-second
challenge and ten-minute registration window share the original start time.

D1–D6 cover server trust, approval evidence, substitution, replay, two
competing processes, emergency stop during commit, rollback and limits.
The approval binds the CSR and SPKI digests, issuer certificate digest
and profile and issuance versions. Step-up is simulated. Synthetic
registration, mock signing and activation are disabled in this suite.
There is no certificate delivery, OS key store, MCP grant or product route.
The verifier and device share an isolated test container with trusted
processes. This is not host-level key isolation.

## Isolated device issuer (05-A4-2b-2)

~~~powershell
./scripts/mcp-lab/permissions.ps1 -IssuerOnly
~~~

This option creates a fresh Linux Compose project. It uses the proof
device and a separate, non-root Rust signer with networking disabled.
The signer has a read-only mount of the disposable PostgreSQL socket
directory. It needs no password, HTTP listener, management session, or
device key. The Alpine database maps OS user nobody to mcp_signer via
peer authentication. A different mapping fails closed. The fixture owner
creates roles and injects faults. The registration modules use a separate
restricted login. Keep these roles, HBA files and migrations in this lab.

The signer creates an ephemeral P-256 root in memory. Only its public DER
is published once, prior to opening registration. Restart with a new project
if the signer exits. The issuer role can call three dedicated functions
to publish the root, reserve a job and store the corresponding result.
The server rechecks the approval before queuing and before acceptance.
It fixes the expiry at preview, capped by the CA and 30 days, rounded
down to whole seconds. Pending handoffs expire in five seconds.

The signer revalidates the CSR and the approved SPKI, then signs a client
certificate with an opaque subject, digitalSignature only, clientAuth only
and explicit CA=false. A separate verifier without private keys checks
the chain, exact DER profile and committed fields. The server also verifies
the signature and key using Node crypto. Only a successful review and audit
can set the job's certificate fingerprint. The ledger alone cannot do so.

I1–I8 use real device proofs and disposable certificates. Two valid results
and four post-signing fault cases account for six signing calls. A separate
P-256 client fixture exercises TLS 1.3 without receiving a session. The
enrolled device receives no certificate or MCP access. The test excludes
host or database administrator compromise, persistent CA storage, delivery,
activation and crash recovery. There is no production startup hook.

## Issuance recovery (05-A4-2b-3)

~~~powershell
./scripts/mcp-lab/permissions.ps1 -RecoveryOnly
~~~

Run this separately from `-IssuerOnly`. Each run creates a new database
and an ephemeral CA. Two Rust workers use independent PostgreSQL connections
under the same CA. Only the recovery overlay loads the fault controls.
The coordinator uses advisory locks to observe the race, interrupts a
writer before commit and disconnects a reader. All affected backends belong
to this disposable project. The final case ends the entire issuer process.

The five-second queue cutoff bounds the start of signing. It never frees
a reservation for reuse. Recovery checks the original administrator session,
registration, scope, stop generation and ledger. A missing acknowledgement
can lead to another verification of the stored DER or a status read. It
cannot initiate another signature. A database error leaves the outcome
unknown. The lab never resets an approval or extends its deadlines.

Only the trusted fixture coordinator can abandon a reservation after
observing worker exit. A live backend PID blocks that decision. Storage and
abandonment serialize on the reservation row under Read Committed. If a
result already exists, retain it for verification. Otherwise abandonment
and its audit commit together, permanently blocking late writes. Neither
a PID nor the test barriers provide a production failure detector.

B4-09 stops both after reservation before signing and after signing before
storage. A late original cannot be accepted even after registration reopens.
B4-01 through B4-10 exercise 12 signing calls, 9 stored originals (8 writes
acknowledged), 5 abandoned reservations and 6 accepted results across
independent requests. Counts include pre-signing exits and post-signing
failures. There is no device delivery, active grant, session or successful
read. The tests discard the CA at exit and do not cover persistent key
storage or recovery after loss of the issuer process.

## Certificate pickup (05-A4-2c-1)

~~~powershell
./scripts/mcp-lab/permissions.ps1 -PickupOnly
~~~

This separate suite runs an ephemeral issuer, a disposable database and a
loopback HTTPS service. The Rust device keeps its registration key in the
same process and pins the lab issuer before enrollment. The proof response
also contains a random ticket. The database stores its hash and the device
omits the ticket from the private UI receipt. Administrator reauthentication
is simulated.

Only an accepted, audited issuance is eligible. The ticket permits a nonce
request. Each nonce lasts at most 60 seconds within the original deadlines.
There is one outstanding nonce per request, up to five per request, five
verification attempts per nonce and 20 new nonces per installation per
minute. Rust signs a pickup-specific message binding the installation,
request, public key, issuer, original certificate, nonce, deadline, validity
and serial. The service verifies the proof outside the transaction, then
rechecks eligibility and commits consumption and release permission together.

Release permission records a server decision. The device separately checks
the entire DER fingerprint, issuer, signature, key, validity and profile.
After an interrupted original response it tries once with a new proof for
the same original. Rejection or a bad certificate ends the attempt. The lab
does not wait out a lost nonce or persist keys across process exits.

C1-00 through C1-10 check concurrent requests, replay, reply loss, wrong
keys and issuer, modified bytes, expiry, limits, missing approval, incomplete
issuance, archive, audit failure and an emergency stop. Ten signing calls
produce ten stored originals. No connection, session or successful read is
created. The isolated device exits after verification.

## First device connection (05-A4-2c-2)

~~~powershell
./scripts/mcp-lab/permissions.ps1 -CompletionOnly
~~~

The isolated Rust device carries the verified DER directly from pickup into
a fresh TLS 1.3 handshake. A rustls signer delegates to the same in-memory
key. The fixture never exports that key. The enrollment listener still has
no completion route. Separate loopback HTTPS children accept only an empty
POST to complete or an empty GET to check the outcome. They return only an
HTTP status, without tokens or grant data. Resumption is disabled.

Each child gets a temporary server identity, trusted public issuer and
restricted database login over IPC. The database trusts this service to
derive both fingerprints from the verified socket. The login can call only
the two completion functions in the private schema. A non-login owner
checks the original approval snapshot, signing ledger, release evidence,
administrator session, membership, overlaps, policy, deadline and stop
generation. Approval snapshots are captured with the existing application
approval. The listener never receives its HMAC secret.

The connection, job link and completion event commit together. A duplicate
checks the stored link and current eligibility without changing the grant
or reapplying first-use versions. A missing response triggers a status
check. Only a confirmed pending request permits a single new POST. An
unknown outcome or exhausted retry stays pending (device exit code 2).
Revocation, archive and stop still block a completed grant. A completed
registration survives administrator logout.

C2-00 through C2-18 include two independent listeners waiting on one job,
commit and response faults, audit failure, expiry and both stop orders.
Every run checks 18 signatures, eight linked historical grants, eight
completion events and zero sessions or successful reads. The coordinator
injects faults only inside this disposable project. Administrator step-up is
simulated. The process discards the key on exit, including pending outcomes.
There is no live MCP client, production listener or migration in this suite.

## First summary with an enrolled device (05-A4-2c-3)

~~~powershell
./scripts/mcp-lab/permissions.ps1 -FirstReadOnly
~~~

Run three times with fresh disposable projects for the integration check.
The Rust process keeps its registration key in memory through pickup,
completion and the first MCP call. It probes session denial before completion.
Only a confirmed connection can enter the stdio loop. Listing tools or
sending invalid arguments creates no session. The two loopback readers
share a temporary session secret and a limited database role. They are
trusted to read target metadata for aggregation. This is not row isolation.

C3-00 through C3-15 check both protocol versions, six distinct counts for
21 approved targets, scope changes, expiry and shared limits across readers
and sessions. The coordinator waits for database locks to test stops,
revocation and cancellation. It also drops a reply after the success audit
commits. Each run expects 14 signatures, 13 linked grants, 22 authorized
reads and 21 delivered summaries. A lost reply never triggers another read
without an explicit call. One linked grant has an unknown completion outcome
at the device and never starts MCP.

Only disposable fixtures enable the health interpretation used by this test.
No probes, persistent key store, product endpoint or external AI are started.
Run the recovery suite separately to check stops on either side of signing,
and the permission suite for individual pause and resume decisions.

## Windows platform key lab (05-A4-3a)

Use PowerShell 7 on Windows with the locked crates cached. The script builds
outside the checkout, offline. The default runs in-memory controls and asks
the Microsoft Platform Crypto Provider about hardware and P-256 support.
It does not create a persisted key.

~~~powershell
./scripts/mcp-lab/windows-key.ps1
./scripts/mcp-lab/windows-key.ps1 -Exercise
~~~

Use the second command only on a designated test account. It creates two
randomly named current-user test keys in succession, one for the signing
checks and one to test cleanup on an injected error. Neither command changes
TPM settings, enumerates existing keys or uses a network endpoint. The lab
never requests machine scope, overwrite, import or a software fallback.

Before signing, the lab reopens the key and checks the hardware provider,
owner, access list, signing-only usage, exact P-256 public key and zero
export policy. It asks for private export sizes in two formats with no output
buffer. Refusal can include an unsupported format. The policy is checked
independently. Inherited grants to additional principals require earlier
explicit denials on this test key. The lab refuses unrecognized permissions
or a conflicting group membership. It leaves the store and parent ACLs alone.

The platform signer uses the same CSR, enrollment and pickup messages and
rustls client adapter as the disposable device. A fixture CA and server use
separate in-memory keys. The TLS 1.3 handshake runs over memory buffers.
A second process receives only the random lab reference and expected public
point over stdin, reopens the key and repeats the checks with fresh challenges.
It returns only an exit status. The creator retains its cleanup handle,
deletes its own key and checks that reopening fails. A forced termination or
power loss can still leave an orphan. Do not bulk-delete keys by prefix.

This is a local compatibility test. It does not attest hardware to a server,
restore a registration after reboot, isolate arbitrary programs running as
the same user, or exercise another account or a locked desktop.

## Windows recovery decisions and storage (05-A4-3b-1)

~~~powershell
./scripts/mcp-lab/windows-profile.ps1
~~~

This test-only target uses offline Cargo dependencies, in-memory device
fixtures and a scripted completion transport. It creates an owner-only
temporary directory and uses Windows user-scoped DPAPI and real file
operations. It does not create a persisted device key or contact a server.

The writer holds an exclusive lock on a separate file. The profile binds
the installation, destination and issuer to independently supplied settings.
The owner, ACL, public key and original certificate are checked on recovery.
The writer stages a protected file in the same directory, flushes and reads
it back, publishes it without overwriting a competing first file, then
revalidates the active record. It never promotes leftover staging files.

Fresh enrollment and restart have separate entry points. A pending restart
checks status first. Only a confirmed pending response permits one final
POST, with that opportunity consumed on disk before sending. A lost reply
triggers a status read. A confirmed profile signals readiness for the next
explicit tool call, not permission to reuse a session. A key reference with
no persisted identity cannot authorize adoption or deletion.

The tests include a second process that exits after persisting the final
attempt and before sending, plus simulated failures at each save boundary.
These checks assume a trusted local parent directory and the latest intact
profile. They do not establish resistance to whole-profile rollback, power
loss or arbitrary applications with the same Windows user privileges.
Persisted platform keys and real completion requests are separate tests.

## Windows platform key restart lab (05-A4-3b-2)

~~~powershell
./scripts/mcp-lab/windows-profile.ps1 -Recovery
./scripts/mcp-lab/windows-profile.ps1 -Recovery -Exercise
~~~

The first command runs offline controls and probes the platform provider.
Use the second only on a designated Windows test account. It creates ten
disposable platform keys in sequence, one per case. It never contacts a
registration service. Completion responses are scripted. The device signs
fresh mutual TLS 1.3 handshakes over memory buffers with resumption disabled.

The initial case must pass normal exit, recovery and cleanup before any
forced exit. The supervisor holds no device key handle. The creator sends
its creation record over a private pipe. Both processes verify a separately
stored, owner-only DPAPI receipt before switching off creator cleanup.
The supervisor waits for process exit before starting recovery, including
when it stops the creator at a specific checkpoint.

The recovery process acquires the profile lock and reads the active profile.
Its independent inputs include the trusted installation, public issuer and
expected digests. The key reference and original device certificate come
only from the profile. A fresh server fixture cannot reissue that certificate.
The tests cover interruption after key binding, original storage, the first
send marker, lost replies, the last attempt marker and just before local
confirmation. They also reject a damaged profile and a second valid leaf
for the same public key. The latter is injected by the creator for that
negative control only.

After both children exit, the supervisor verifies the live creation record,
account, provider, exact key, permissions and public point. It deletes that
test key and confirms absence before clearing the receipt. Profile contents
cannot authorize deletion. Any uncertain result stops the suite. An existing
`Dorack-Restart-Lab-3b2` directory under Local AppData blocks another run.
Keep it for manual review after an interruption. Never delete keys by prefix
or use an old receipt as automatic cleanup authority. An uncontrolled loss
of the creator before handoff can still leave an orphan. The pre-handoff
interruption case uses a mock only.

## Windows enrollment through first summary (05-A4-3b-3a)

Use PowerShell 7 with cached Rust dependencies, Node and a local Docker
Desktop Linux engine on the current Windows test account.

~~~powershell
./scripts/mcp-lab/windows-profile.ps1 -Integration
./scripts/mcp-lab/windows-profile.ps1 -Integration -Exercise
~~~

Both modes check MCP discovery, listing, invalid arguments and a valid
summary against the offline mock before starting a disposable first-read
project. The default checks rejection for the wrong TLS issuer, server name,
HTTP authority and clients without a certificate. It expects no
registration, device issuance, grant, session or read.

Only the second command creates a persisted platform key. It repeats the
controls before creating a single key. One creator enrolls, receives the
original issued leaf, saves it and completes the connection. The supervisor
waits for exit. A new process locks the profile, verifies the original and
reopens the platform key. Discovery, listing tools and an invalid call must
leave zero sessions and reads. The single valid call must yield exactly
the six fixture counts for 21 targets with one activation and one read.
The supervisor uses the same independent cleanup receipt as the restart
lab. Preserve any unresolved record for manual review.

The Windows test uses non-TTY Docker exec streams to reach fixed registration,
completion and reader sockets inside the isolated tests container. TLS
terminates at the existing listeners. No host port, private key mount,
system trust change or application listener is needed. The separate control
socket carries the public bootstrap settings, the private approval receipt
and test synchronization messages. The pickup ticket stays with the creator.
The coordinator simulates administrator approval. This harness trusts
the local Docker engine and the test account, including the ability of
test processes to invoke Docker. It does not provision production access.
The stop-ordering suite below extends this boundary through the first
session request.

## Windows completion recovery (05-A4-3b-3b)

Use the same isolated prerequisites and cleanup rules as above. Run the
Linux completion suite first for the two-listener lock and rollback controls.

~~~powershell
./scripts/mcp-lab/permissions.ps1 -CompletionOnly
./scripts/mcp-lab/windows-profile.ps1 -CompletionRecovery
./scripts/mcp-lab/windows-profile.ps1 -CompletionRecovery -Exercise
~~~

Without `-Exercise` the Windows command runs only the keyless controls.
The last command runs 15 trials including the normal case. Each creates
one disposable platform key and a fresh Compose project. A failure stops
the sequence. To repeat a subset, append e.g. `-Cases lost,rollback`.
Never remove an unresolved ownership receipt to start another run.

Before storing the issued certificate the creator waits for the supervisor
to acknowledge its fingerprint. The supervisor checks the installation,
issuer and reference binding independently of the cleanup receipt. In
`lost` and `rollback`, the listener withholds the HTTP reply. The coordinator
checks the transaction from a separate DB connection before the supervisor
terminates the creator. It verifies socket closure and the exact request
prefix before restarting. Other trials drop replies with the client alive,
interrupt profile publication, exhaust the last POST, expire approval,
fail the activation audit or restore a sealed pre-confirmation file.

Device receipts and server decisions are checked separately. The job link,
grant identity, approved scope, targets, expiry and activation must agree.
Only a locally confirmed device may serve MCP. Blocked cases must issue
no session and perform no read. The supervisor survives all child exits.
Restoring a whole older profile can rewind its local POST budget. Server
deduplication does not guarantee a lifetime request limit across restores.

## Windows emergency stop during enrollment (05-A4-3b-3c-1)

Use the same isolated Windows account and local Docker engine. Run
`permissions.ps1 -CompletionOnly` and `permissions.ps1 -FirstReadOnly`
first. The following commands run the keyless controls and the opt-in
suite respectively.

~~~powershell
./scripts/mcp-lab/windows-profile.ps1 -StopOrdering
./scripts/mcp-lab/windows-profile.ps1 -StopOrdering -Exercise
~~~

The second command creates four disposable platform keys, one per fresh
Compose project. Use `-Cases stop-first` to select just one case. Each
stop must advance the stop generation and lock new registrations.

| Case | Stop point | Expected result |
| --- | --- | --- |
| `stop-audit` | The completion transaction is blocked by the coordinator's audit lock. | The completion transaction rolls back. No link or activation survives. |
| `stop-committed` | The coordinator observes the committed link before the listener discards its reply. | One link and activation survive. The device observes a lost reply followed by GET 403. |
| `stop-retry` | The device has read back its spent marker after GET 202. | The last POST gets 403. No link or activation survives. |
| `stop-first` | The restarted device has listed tools and rejected invalid arguments. | The explicit call receives only a generic error. The single session request gets 403 and the confirmed file stays unchanged. |

The first three cases reopen only the registration gate before restarting
the refused device. There must be no new completion request or tool startup.
All four require zero issued sessions and zero reads. The listener and
device traces are checked separately. The coordinator retains the stop
privilege. No device or reader receives an administrative credential.
The independent receipt and cleanup rules of the restart lab still apply.

## Windows resume and first-read decisions (05-A4-3b-3c-2 and 3c-3)

Use the same disposable Windows account, local Docker engine and protected
cleanup records. Run the permission and first-read controls before using
persisted keys. The final command exercises four keys, one per project.

~~~powershell
./scripts/mcp-lab/permissions.ps1
./scripts/mcp-lab/permissions.ps1 -FirstReadOnly
./scripts/mcp-lab/windows-profile.ps1 -ReadRecovery
./scripts/mcp-lab/windows-profile.ps1 -ReadRecovery -Exercise
~~~

The two-connection permissions test checks concurrent resume of A,
one revision increment and one management action. Both old sessions
and a new session request for B must fail. The Windows cases use one
device each. Select a subset with e.g. `-Cases resume,lost-read`.

| Case | Required result |
| --- | --- |
| `resume` | After the first summary, stop twice and resume only the reviewed connection. The same Rust process gets one 403 on its old session. The next explicit call gets a fresh session and one more summary. |
| `stop-session` | A stop during session insertion rolls back issuance. No attempt, success audit or summary survives. |
| `stop-read` | A stop during insertion of the success audit leaves one session and one reserved attempt. No successful release or last-use timestamp survives. |
| `lost-read` | Drop the response after the first successful release. Verify one allowance and no receipt before requesting another summary. End with two allowances, one receipt and one session. |

The stop cases check which database transaction is blocking the reader
before committing the stop. The coordinator checks the exact request
sequence and database state before authorizing each subsequent test call.
Rust checks the generic error or the six expected counts independently.

An isolated, non-listening child calls the management preview and resume
functions. Its temporary reviewer role can approve a generation and write
management actions. The coordinator disables that login and deletes the
fixture session after review. The old preview must fail after the second
stop. The registration and reader processes receive no reviewer credentials.
This suite does not expose a management endpoint or configure a live AI client.

## Rust integration suite

~~~powershell
./scripts/mcp-lab/permissions.ps1 -WithRust
~~~

This runs the permission and HTTPS suites plus a Linux Rust stdio process in the disposable app container. The first Docker build needs the locked crates and the pinned Rust toolchain image. Compilation of the actual runner and its unit test then run offline. The default Rust build and Windows comparison still use fixtures.

The optional `transport` build uses a dedicated one-shot Unix socket in a private tmpfs directory for the ephemeral leaf, key, trust root and port. The launcher supplies no application environment, database password or credentials on the command line or MCP stdin. This lab arrangement assumes trusted processes in the container. It does not test isolation from a malicious local user, an OS key store or device registration. Never use the launcher with actual infrastructure or real keys.

- The Rust process connects only to loopback with a fixed test DNS identity, two hard-coded paths and a fresh TLS 1.3 connection per request. The client uses its explicit trust root, disables TLS session resumption and does not follow redirects, use environment proxies or retry reads.
- Tool discovery does not establish a session. A read gets or refreshes an in-memory session under a mutex. The renewal margin is a quarter of its lifetime, capped at two seconds. Only a subsequent explicit call can retry after denial. Each call has a five-second deadline covering refresh and read. Cancellation drops the request and its connection.
- The authenticated session supplies the expected total. A strict six-field decoder rejects malformed, excessive or inconsistent summaries. The response body is limited to 1 KiB and only the validated counts produce text and structured content.
- The real TypeScript listener and PostgreSQL check grants of 1, 8 and 17 nodes, independent sessions, emergency stop, manual recovery and cancellation during a blocked read. An isolated HTTPS test double covers bad responses, near-expiry parallel calls, wrong identities, redirects, timeouts and abrupt termination. The suite checks for unexpected output and sentinel values without logging payloads.

## Offline mock contract

- The client tests both per-request version metadata with `server/discover` (2026-07-28) and the `initialize` handshake (2025-11-25). It logs the discovery list separately because the SDKs advertise different sets. The legacy handshake is exercised independently.
- Both SDKs serve only `get_status_summary({})`. The guards before the SDK restrict request size to 16 KiB including LF and check for duplicate JSON keys before any lossy conversion. They implement only the subset used by this experiment. Protocol metadata cannot select a target.
- A trusted list of eight synthetic subjects is represented by a constant. The fixture body must fit in 1 KiB, contain exactly six unsigned integer literals within the schema bounds and sum to eight. The output is rebuilt from counts. A failed read returns only the fixed tool error `Unavailable`.
- The default mode always uses the first fixture. With `DORACK_MOCK=suite`, eligible calls advance through the fixtures in order. Omitted fixture flags mean normal operation, and synthetic time is fixed at 1. Only the initial result and recovery fixture may succeed. The delayed fixture exceeds the 80 ms timeout. In `slow` mode a 250 ms read has a 500 ms deadline for cancellation and EOF checks.
- The client checks both content forms, rejected inputs, unavailable methods, policy failures, malformed upstream results, cancellation, EOF, oversized frames, stderr and unexpected stdout. Policy flags model decisions already made by an imaginary upstream. There is no authorization store, real audit, shared quota, revocation race handling or API integration here.

## Measurements

`-Bench` uses the same client, a warmed filesystem and the default fixture. Each of 30 fresh processes per language is timed from launch through discovery and the first successful tool response. Two persistent processes then receive ten warmups each and 200 sequential timed calls each. Order alternates on each round. Timings include local pipes and client protocol processing. Median averages the two central values for even samples. The 95th percentile uses nearest rank.

After the calls, five paired Windows process samples measure working set and private bytes with a 500 ms pause before each sample. File sizes are uncompressed bytes, with Node and the bundle reported separately. The mock timings exclude network, database, authorization, audit and model latency. They cannot predict live request latency.
