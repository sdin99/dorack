# syntax=docker/dockerfile:1
FROM rust:1.100-alpine@sha256:b8769b1979dc43609b76fbdedeef1cf9eab05958d18dea18cf8a73e6f50a4ba8 AS compiler
WORKDIR /lab/rust
COPY rust/Cargo.toml rust/Cargo.lock ./
RUN mkdir src && echo 'fn main() {}' > src/main.rs && cargo build --release --locked --features transport -j 4 && cargo clean --release -p dorack-mock

FROM compiler AS binary
COPY tool.json fixtures.json /lab/
COPY rust/src ./src
RUN --network=none cargo test --offline --locked --release --features transport -j 4 && \
    cargo build --offline --locked --release --features transport -j 4

FROM runtime
COPY --from=binary /lab/rust/target/release/dorack-mock /usr/local/bin/dorack-mcp-lab
