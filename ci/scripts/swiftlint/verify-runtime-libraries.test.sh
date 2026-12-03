#!/usr/bin/env bash
set -euo pipefail
swiftlint_test_root=$(mktemp -d)
trap 'rm -rf "$swiftlint_test_root"' EXIT
swiftlint_test_script=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/verify-runtime-libraries.py

# A fake readelf prints the NEEDED entries recorded for each file's basename.
cat >"$swiftlint_test_root/readelf" <<'SH'
#!/usr/bin/env bash
file=$(basename "$2")
if [ -f "$FAKE_NEEDED/$file" ]; then
  while IFS= read -r soname; do
    printf ' 0x0000000000000001 (NEEDED)             Shared library: [%s]\n' "$soname"
  done <"$FAKE_NEEDED/$file"
fi
SH
chmod +x "$swiftlint_test_root/readelf"
export READELF="$swiftlint_test_root/readelf" FAKE_NEEDED="$swiftlint_test_root/needed"

swiftlint_test_case() {
  rm -rf "$swiftlint_test_root/out" "$swiftlint_test_root/toolchain" "$FAKE_NEEDED"
  mkdir -p "$swiftlint_test_root/out/bin" "$swiftlint_test_root/out/lib" \
    "$swiftlint_test_root/toolchain/linux" "$FAKE_NEEDED"
  for toolchain_library in libswiftCore.so libswiftObservation.so libswiftChained.so; do
    printf '\177ELF' >"$swiftlint_test_root/toolchain/linux/$toolchain_library"
  done
  printf '\177ELF' >"$swiftlint_test_root/out/bin/swiftlint"
  printf '\177ELF' >"$swiftlint_test_root/out/lib/libswiftCore.so"
  printf 'not an elf file\n' >"$swiftlint_test_root/out/lib/notes.txt"
}
swiftlint_test_run() {
  python3 "$swiftlint_test_script" "$swiftlint_test_root/out" "$swiftlint_test_root/toolchain" \
    >"$swiftlint_test_root/log" 2>&1
}

# Accepted: Swift libraries shipped, system libraries left to the runtime image.
swiftlint_test_case
printf 'libswiftCore.so\nlibc.so.6\nlibcurl.so.4\n' >"$FAKE_NEEDED/swiftlint"
swiftlint_test_run

# Rejected: the binary links a toolchain library that is not shipped.
swiftlint_test_case
printf 'libswiftCore.so\nlibswiftObservation.so\n' >"$FAKE_NEEDED/swiftlint"
if swiftlint_test_run; then
  echo "SwiftLint runtime check accepted an unshipped Swift library" >&2
  exit 1
fi
rg -Fq "toolchain/linux/libswiftObservation.so" "$swiftlint_test_root/log"

# Rejected: a missing library's own toolchain dependencies are reported together.
swiftlint_test_case
printf 'libswiftObservation.so\n' >"$FAKE_NEEDED/libswiftCore.so"
printf 'libswiftChained.so\n' >"$FAKE_NEEDED/libswiftObservation.so"
printf 'libswiftCore.so\n' >"$FAKE_NEEDED/swiftlint"
if swiftlint_test_run; then
  echo "SwiftLint runtime check accepted an unshipped transitive Swift library" >&2
  exit 1
fi
rg -Fq "libswiftObservation.so" "$swiftlint_test_root/log"
rg -Fq "libswiftChained.so" "$swiftlint_test_root/log"
echo "SwiftLint runtime library controls passed: three cases"
