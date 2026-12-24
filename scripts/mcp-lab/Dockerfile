# syntax=docker/dockerfile:1
# Compose replaces this stage with the app image it has just built.
FROM scratch AS runtime

FROM rust:1.100-alpine@sha256:b8769b1979dc43609b76fbdedeef1cf9eab05958d18dea18cf8a73e6f50a4ba8 AS compiler
WORKDIR /lab/rust
COPY rust/Cargo.toml rust/Cargo.lock ./
RUN mkdir src && echo 'fn main() {}' > src/main.rs && cp src/main.rs src/proof.rs && cp src/main.rs src/issuer.rs && \
    cargo build --release --locked --features transport -j 4 && cargo clean --release -p dorack-mock

FROM compiler AS proof-compiler
RUN cargo build --release --locked --features proof --bin dorack-proof -j 4 && cargo clean --release -p dorack-mock
COPY rust/src/proof.rs rust/src/wire.rs rust/src/channel.rs rust/src/csr.rs rust/src/enrollment.rs src/
RUN --network=none cargo test --offline --locked --release --features proof --bin dorack-proof -j 4 && \
    cargo build --offline --locked --release --features proof --bin dorack-proof -j 4

FROM runtime AS proof-lab
COPY --from=proof-compiler /lab/rust/target/release/dorack-proof /usr/local/bin/dorack-proof
USER 1000:1000

FROM compiler AS issuer-deps
RUN cargo build --release --locked --features issuer --bin dorack-issuer -j 4 && cargo clean --release -p dorack-mock

FROM issuer-deps AS signer
COPY tool.json /lab/
COPY rust/src ./src
RUN --network=none cargo test --offline --locked --release --features issuer --bin dorack-issuer -j 4 && \
    cargo build --offline --locked --release --features issuer --bin dorack-issuer --bin dorack-proof -j 4

FROM scratch AS issuer
COPY --from=signer /lab/rust/target/release/dorack-issuer /issuer
USER 65534:65534
ENTRYPOINT ["/issuer"]

FROM runtime AS issuer-tests
COPY --from=signer /lab/rust/target/release/dorack-proof /usr/local/bin/dorack-proof
USER 1000:1000

FROM compiler AS binary
COPY tool.json fixtures.json /lab/
COPY rust/src ./src
RUN --network=none cargo test --offline --locked --release --features transport -j 4 && \
    cargo build --offline --locked --release --features transport -j 4

FROM runtime
COPY --from=binary /lab/rust/target/release/dorack-mock /usr/local/bin/dorack-mcp-lab
USER 1000:1000
