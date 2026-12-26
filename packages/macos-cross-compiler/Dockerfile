# macos-cross-compiler: build macOS, iOS, and Mac Catalyst software on Linux.
#
# One image per macOS SDK (see sdks.json). The build context is this package
# directory, which must hold .stage/<SDK>/ from scripts/stage-xcode.sh — CI
# downloads it from the private apple-sdks bucket by the sha256 in sdks.json.
#
#   docker build --build-arg SDK=27 .
#
# Stages: `cctools` (Apple's ld64 + libtapi, the slow part, cached across
# tags), `image` (the published toolchain), `smoke` (builds every sample).
ARG SWIFT_IMAGE=swift:6.4.3-noble@sha256:2bc2056cd84d930f86b8a292858f7696b0e469e95d06cd74f4a542666dd32222
# The apt.llvm.org suite, so the major only. rustc's bundled LLVM governs it:
# take a bump only when the pinned Rust needs a newer major.
# renovate: datasource=github-releases depName=llvm/llvm-project extractVersion=^llvmorg-(?<version>\d+)\.\d+\.\d+$
ARG LLVM_VERSION=23
ARG LLVM_ARCHIVE_SIGNER_SHA256=8b2a587ffd672c4687e7581dad4b2f6c1bb2ad6b480cd9771ba2ff48e0b8c75d

# ── Apple's open-source ld64 and cctools, with Apple's libtapi so ld64 reads
# the SDK's .tbd stubs. Built from the same Swift image as the final stage: it
# links that image's libdispatch and BlocksRuntime.
FROM ${SWIFT_IMAGE} AS cctools
SHELL ["/bin/bash", "-o", "pipefail", "-c"]
ARG LLVM_VERSION
ARG LLVM_ARCHIVE_SIGNER_SHA256
# apple-libtapi (Apple's .tbd stub library) and cctools-port, pinned by commit.
# renovate: datasource=git-refs depName=apple-libtapi packageName=https://github.com/tpoechtrager/apple-libtapi ref=HEAD
ARG TBD_LIBRARY_COMMIT=2a5705470a92691520fa2ff589482ea6c4039740
# renovate: datasource=git-refs depName=cctools-port packageName=https://github.com/tpoechtrager/cctools-port ref=HEAD
ARG CCTOOLS_COMMIT=ef969083aecf77dee1814d6961a06b88af23edef
# apt-snapshot.sh pins every package to one dated archive.
# LLVM comes from apt.llvm.org, pinned by major version (LLVM_VERSION).
# hadolint ignore=DL3008
RUN --mount=type=bind,from=apt-snapshot,source=apt-snapshot.sh,target=/tmp/apt-snapshot.sh \
    bash /tmp/apt-snapshot.sh && apt-get update \
 && apt-get install -y --no-install-recommends git cmake ninja-build python3 autoconf automake make uuid-dev libssl-dev curl gnupg ca-certificates \
 && curl -fsSL https://apt.llvm.org/llvm-snapshot.gpg.key -o /tmp/llvm-snapshot.gpg.key \
 && printf '%s  %s\n' "${LLVM_ARCHIVE_SIGNER_SHA256}" /tmp/llvm-snapshot.gpg.key | sha256sum -c - \
 && gpg --dearmor -o /usr/share/keyrings/llvm.gpg /tmp/llvm-snapshot.gpg.key \
 && rm /tmp/llvm-snapshot.gpg.key \
 && echo "deb [signed-by=/usr/share/keyrings/llvm.gpg] https://apt.llvm.org/noble/ llvm-toolchain-noble-$LLVM_VERSION main" > /etc/apt/sources.list.d/llvm.list \
 && apt-get update && apt-get install -y --no-install-recommends "llvm-$LLVM_VERSION-dev"
RUN git clone https://github.com/tpoechtrager/apple-libtapi.git /tmp/apple-libtapi \
 && cd /tmp/apple-libtapi && git checkout "$TBD_LIBRARY_COMMIT" \
 && INSTALLPREFIX=/opt/cctools CC=clang CXX=clang++ JOBS="$(nproc)" ./build.sh && ./install.sh
RUN mkdir -p /tmp/include/block && ln -s /usr/lib/swift/Block/Block.h /tmp/include/block/Block.h \
 && git clone https://github.com/tpoechtrager/cctools-port.git /tmp/cctools-port \
 && cd /tmp/cctools-port/cctools && git checkout "$CCTOOLS_COMMIT" \
 && ./configure --prefix=/opt/cctools --target=arm64-apple-darwin CC=clang CXX=clang++ \
      --with-llvm-config="/usr/bin/llvm-config-$LLVM_VERSION" --with-libtapi=/opt/cctools \
      CFLAGS="-I/usr/lib/swift -I/tmp/include" CXXFLAGS="-I/usr/lib/swift -I/tmp/include" \
      LDFLAGS="-L/usr/lib/swift/linux -Wl,-rpath,/usr/lib/swift/linux -Wl,-rpath,/opt/cctools/lib" \
 && make -j"$(nproc)" && make install

# ── The toolchain.
FROM ${SWIFT_IMAGE} AS image
SHELL ["/bin/bash", "-o", "pipefail", "-c"]
ARG TARGETARCH
ARG LLVM_VERSION
ARG LLVM_ARCHIVE_SIGNER_SHA256
ARG SDK=27
# Must match the rust pin in the repo's .mise.toml.
# renovate: datasource=rust-version depName=rust
ARG RUST_VERSION=1.100.1
# renovate: datasource=github-tags depName=rust-lang/rustup
ARG RUSTUP_VERSION=1.29.3
ARG RUSTUP_INIT_SHA256_AMD64=b1c8cb14e30889e7e2999e6b69e62d9e9b9ffc0f4df8180564d306d9680e6c55
ARG RUSTUP_INIT_SHA256_ARM64=9f608c142e0e38a78957d0661ba1dfaf0b6fb37184cfaa4b9a0aa57af6184282
# Not RCODESIGN_*: rcodesign reads every RCODESIGN_ variable as configuration.
# renovate: datasource=github-releases depName=indygreg/apple-platform-rs extractVersion=^apple-codesign/(?<version>.*)$
ARG APPLE_CODESIGN_VERSION=0.29.0
ARG APPLE_CODESIGN_SHA256_AMD64=dbe85cedd8ee4217b64e9a0e4c2aef92ab8bcaaa41f20bde99781ff02e600002
ARG APPLE_CODESIGN_SHA256_ARM64=4af92c87ddf52f5f2d1258a3b4e56c7dcb8f1b2468df744976c5f139e031961f

# LLVM matching rustc's (1.99.0 → LLVM 23.1): the Rust static archive carries
# bitcode that older LLVM tools (lipo, ar, LTO) cannot read.
# apt-snapshot.sh pins every package to one dated archive.
# LLVM comes from apt.llvm.org, pinned by major version (LLVM_VERSION).
# hadolint ignore=DL3008
RUN --mount=type=bind,from=apt-snapshot,source=apt-snapshot.sh,target=/tmp/apt-snapshot.sh \
    bash /tmp/apt-snapshot.sh && apt-get update \
 && apt-get install -y --no-install-recommends file jq curl ca-certificates xz-utils zip gnupg \
 && curl -fsSL https://apt.llvm.org/llvm-snapshot.gpg.key -o /tmp/llvm-snapshot.gpg.key \
 && printf '%s  %s\n' "${LLVM_ARCHIVE_SIGNER_SHA256}" /tmp/llvm-snapshot.gpg.key | sha256sum -c - \
 && gpg --dearmor -o /usr/share/keyrings/llvm.gpg /tmp/llvm-snapshot.gpg.key \
 && rm /tmp/llvm-snapshot.gpg.key \
 && echo "deb [signed-by=/usr/share/keyrings/llvm.gpg] https://apt.llvm.org/noble/ llvm-toolchain-noble-$LLVM_VERSION main" > /etc/apt/sources.list.d/llvm.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends "llvm-$LLVM_VERSION" \
 && rm -rf /var/lib/apt/lists/* \
 && ln -s "/usr/lib/llvm-$LLVM_VERSION" /usr/lib/llvm-apple \
 # Build scripts call these by their Apple names.
 && ln -s /usr/lib/llvm-apple/bin/llvm-lipo /usr/local/bin/lipo \
 && ln -s /usr/lib/llvm-apple/bin/llvm-install-name-tool /usr/local/bin/install_name_tool \
 && ln -s /usr/lib/llvm-apple/bin/llvm-otool /usr/local/bin/otool \
 && ln -s /usr/lib/llvm-apple/bin/dsymutil /usr/local/bin/dsymutil \
 # Host C compiler for cargo build scripts and proc-macros.
 && ln -s /usr/bin/clang /usr/local/bin/cc && ln -s /usr/bin/clang++ /usr/local/bin/c++ \
 # Off an Apple host clang assumes an ancient ld64 and passes `-macosx_version_min`
 # instead of `-platform_version`; 956 is the ld64 this image ships. A driver
 # config file reaches every clang invocation, including the links Swift Build
 # issues itself; it is inert for Linux targets.
 && echo "-mlinker-version=956" | tee /usr/bin/clang.cfg > /usr/bin/clang++.cfg

# Apple's ld64 is the one Darwin linker: it reads the SDK's .tbd stubs through
# libtapi, links Mac Catalyst (whose re-exported macOS-only libraries LLVM's
# ld64.lld rejects), and implements the relocatable `ld -r` links Swift Build
# uses to merge package targets. Its LTO support uses LLVM 23's libLTO, which
# reads the bitcode rustc emits.
COPY --from=cctools /opt/cctools /opt/cctools
RUN ln -s /opt/cctools/bin/arm64-apple-darwin-ld /usr/local/bin/ld64 \
 # Apple's libtool, under its own name: Swift Build parses its version banner.
 && ln -s /opt/cctools/bin/arm64-apple-darwin-libtool /usr/local/bin/libtool

ENV RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo PATH=/opt/cargo/bin:$PATH
RUN case "${TARGETARCH}" in \
        amd64) host=x86_64; rustup_sha256="${RUSTUP_INIT_SHA256_AMD64}" ;; \
        arm64) host=aarch64; rustup_sha256="${RUSTUP_INIT_SHA256_ARM64}" ;; \
        *) echo "unsupported architecture: ${TARGETARCH}" >&2; exit 1 ;; \
    esac \
 && curl -fsSL "https://static.rust-lang.org/rustup/archive/${RUSTUP_VERSION}/${host}-unknown-linux-gnu/rustup-init" -o /tmp/rustup-init \
 && printf '%s  %s\n' "${rustup_sha256}" /tmp/rustup-init | sha256sum -c - \
 && chmod +x /tmp/rustup-init \
 && /tmp/rustup-init -y --no-modify-path --profile minimal --default-toolchain "${RUST_VERSION}" \
    --target aarch64-apple-darwin --target x86_64-apple-darwin --target aarch64-apple-ios --target aarch64-apple-ios-macabi --target x86_64-apple-ios-macabi \
 && rm /tmp/rustup-init

RUN case "${TARGETARCH}" in \
        amd64) host=x86_64; codesign_sha256="${APPLE_CODESIGN_SHA256_AMD64}" ;; \
        arm64) host=aarch64; codesign_sha256="${APPLE_CODESIGN_SHA256_ARM64}" ;; \
        *) echo "unsupported architecture: ${TARGETARCH}" >&2; exit 1 ;; \
    esac \
 && curl -fsSL "https://github.com/indygreg/apple-platform-rs/releases/download/apple-codesign%2F${APPLE_CODESIGN_VERSION}/apple-codesign-${APPLE_CODESIGN_VERSION}-${host}-unknown-linux-musl.tar.gz" -o /tmp/apple-codesign.tar.gz \
 && printf '%s  %s\n' "${codesign_sha256}" /tmp/apple-codesign.tar.gz | sha256sum -c - \
 && tar -xzf /tmp/apple-codesign.tar.gz -C /usr/local/bin --strip-components=1 --wildcards '*/rcodesign' \
 && rm /tmp/apple-codesign.tar.gz

# Linux builds of the SwiftUI macros Xcode ships only as macOS binaries.
COPY macros /opt/apple/macros
RUN cd /opt/apple/macros \
 && swift build --disable-automatic-resolution -c release --product AppleMacros \
 && install -D .build/release/AppleMacros /opt/apple/plugins/AppleMacros \
 && rm -rf .build

# The xcodebuild stand-in: builds an XcodeGen application target.
COPY applebuild /opt/apple/applebuild
RUN cd /opt/apple/applebuild \
 && swift build --disable-automatic-resolution -c release --product applebuild \
 && install -D .build/release/applebuild /usr/local/bin/applebuild \
 && rm -rf .build

# The Apple SDK material for this image's SDK version, wired into the
# toolchain the way an Xcode developer directory is (see setup-toolchain.sh).
COPY .stage/${SDK}/sdks /opt/apple/sdks
COPY .stage/${SDK}/swift-resource /opt/apple/swift-resource
COPY .stage/${SDK}/clang-darwin /opt/apple/clang-darwin
COPY .stage/${SDK}/platforms /opt/apple/platforms
COPY .stage/${SDK}/version.plist /opt/apple/version.plist
COPY scripts/setup-toolchain.sh /opt/apple/setup-toolchain.sh
RUN /opt/apple/setup-toolchain.sh
ENV DEVELOPER_DIR=/opt/apple/Developer \
    MACOS_SDK=/opt/apple/sdks/MacOSX.sdk \
    IOS_SDK=/opt/apple/sdks/iPhoneOS.sdk

# clang, clang++, and swiftc per Apple target, under friendly and Rust-target names.
COPY scripts/apple-target scripts/apple-clang scripts/apple-swiftc /usr/local/bin/
RUN for t in arm64-apple-macos x86_64-apple-macos arm64-apple-ios arm64-apple-ios-macabi x86_64-apple-ios-macabi; do \
      ln -s apple-clang "/usr/local/bin/$t-clang"; ln -s apple-clang "/usr/local/bin/$t-clang++"; \
      ln -s apple-swiftc "/usr/local/bin/$t-swiftc"; \
    done \
 && for t in aarch64-apple-darwin x86_64-apple-darwin aarch64-apple-ios aarch64-apple-ios-macabi; do \
      ln -s apple-clang "/usr/local/bin/$t-clang"; ln -s apple-clang "/usr/local/bin/$t-clang++"; \
    done
ENV \
    CARGO_TARGET_AARCH64_APPLE_DARWIN_LINKER=aarch64-apple-darwin-clang CC_aarch64_apple_darwin=aarch64-apple-darwin-clang CXX_aarch64_apple_darwin=aarch64-apple-darwin-clang++ AR_aarch64_apple_darwin=/usr/lib/llvm-apple/bin/llvm-ar \
    CARGO_TARGET_X86_64_APPLE_DARWIN_LINKER=x86_64-apple-darwin-clang CC_x86_64_apple_darwin=x86_64-apple-darwin-clang CXX_x86_64_apple_darwin=x86_64-apple-darwin-clang++ AR_x86_64_apple_darwin=/usr/lib/llvm-apple/bin/llvm-ar \
    CARGO_TARGET_AARCH64_APPLE_IOS_LINKER=aarch64-apple-ios-clang CC_aarch64_apple_ios=aarch64-apple-ios-clang CXX_aarch64_apple_ios=aarch64-apple-ios-clang++ AR_aarch64_apple_ios=/usr/lib/llvm-apple/bin/llvm-ar \
    CARGO_TARGET_AARCH64_APPLE_IOS_MACABI_LINKER=aarch64-apple-ios-macabi-clang CC_aarch64_apple_ios_macabi=aarch64-apple-ios-macabi-clang CXX_aarch64_apple_ios_macabi=aarch64-apple-ios-macabi-clang++ AR_aarch64_apple_ios_macabi=/usr/lib/llvm-apple/bin/llvm-ar \
    CARGO_TARGET_X86_64_APPLE_IOS_MACABI_LINKER=x86_64-apple-ios-macabi-clang CC_x86_64_apple_ios_macabi=x86_64-apple-ios-macabi-clang CXX_x86_64_apple_ios_macabi=x86_64-apple-ios-macabi-clang++ AR_x86_64_apple_ios_macabi=/usr/lib/llvm-apple/bin/llvm-ar

WORKDIR /workspace
LABEL org.opencontainers.image.source="https://github.com/shepherdjerred/monorepo" \
      org.opencontainers.image.description="Build macOS, iOS, and Mac Catalyst software on Linux: Swift, SwiftUI, C, C++, Objective-C, and Rust." \
      org.opencontainers.image.title="macos-cross-compiler"
ARG VERSION=dev
ARG GIT_SHA=unknown
LABEL org.opencontainers.image.version="$VERSION" org.opencontainers.image.revision="$GIT_SHA"

# ── Every promise, exercised: applebuild's unit tests, then each sample built
# for each platform with the resulting Mach-O files checked.
FROM image AS smoke
RUN cd /opt/apple/applebuild && swift test --disable-automatic-resolution && rm -rf .build
COPY samples /samples
RUN /samples/smoke.sh
