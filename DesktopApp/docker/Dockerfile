FROM ubuntu:22.04
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential ca-certificates cmake curl file git libappindicator3-dev libgtk-3-dev \
    librsvg2-dev libssl-dev libwebkit2gtk-4.1-dev patchelf pkg-config \
  && rm -rf /var/lib/apt/lists/*
ENV RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo PATH=/opt/cargo/bin:$PATH
RUN curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain stable \
  && chmod -R a+rX /opt/rustup /opt/cargo
RUN mkdir -m 1777 /cargo /target
ENV CARGO_HOME=/cargo CARGO_TARGET_DIR=/target HOME=/tmp
