#!/bin/sh
# Launches the binary named like this file (swiftlint or swift-format). Scope
# Swift's runtime lookup to that tool, never the caller's other tools.
set -eu
runtime_launcher=$(readlink -f "$0")
runtime=$(dirname "$runtime_launcher")
export LINUX_SOURCEKIT_LIB_PATH="$runtime/lib/libsourcekitdInProc.so"
export LD_LIBRARY_PATH="$runtime/lib"
exec "$runtime/bin/$(basename "$runtime_launcher")" "$@"
