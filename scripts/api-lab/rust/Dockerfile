# syntax=docker/dockerfile:1
# Compose replaces this stage with the app image it has just built.
FROM scratch AS runtime

FROM rust:1.100-alpine@sha256:b8769b1979dc43609b76fbdedeef1cf9eab05958d18dea18cf8a73e6f50a4ba8 AS compiler
WORKDIR /work
COPY Cargo.toml Cargo.lock ./
RUN mkdir src && echo 'fn main() {}' > src/main.rs && cargo build --locked --release -j 4 && cargo clean -p dorack-api-lab --release

FROM compiler AS binary
COPY src ./src
RUN --network=none cargo test --release --locked --offline -j 4 && cargo build --release --locked --offline -j 4

FROM runtime
COPY --from=binary /work/target/release/dorack-api-lab /usr/local/bin/dorack-api-lab
USER 1000:1000
