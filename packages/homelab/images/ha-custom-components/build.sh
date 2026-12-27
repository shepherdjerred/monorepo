#!/usr/bin/env bash
# Download, SHA-256 verify, extract, patch, and stage every Home Assistant
# custom component and frontend plugin at image build time.
set -euo pipefail

MANIFEST="${1:?usage: build.sh <components.json> <patches-dir> <output-dir>}"
PATCHES_DIR="${2:?usage: build.sh <components.json> <patches-dir> <output-dir>}"
OUT_DIR="${3:?usage: build.sh <components.json> <patches-dir> <output-dir>}"

mkdir -p "${OUT_DIR}/custom_components" "${OUT_DIR}/www/community"

compute_marker() {
  python3 - "$@" <<'PY'
import hashlib, pathlib, sys
version, sha256, *patch_paths = sys.argv[1:]
h = hashlib.sha256()
h.update(version.encode("utf-8"))
h.update(b"\0")
h.update(sha256.encode("utf-8"))
for p in patch_paths:
    h.update(b"\0")
    h.update(pathlib.Path(p).read_bytes())
print(f"{version}-{h.hexdigest()[:16]}")
PY
}

count="$(jq 'length' "${MANIFEST}")"
for ((i = 0; i < count; i++)); do
  repo="$(jq -r ".[$i].repo" "${MANIFEST}")"
  version="$(jq -r ".[$i].version" "${MANIFEST}")"
  sha256="$(jq -r ".[$i].sha256" "${MANIFEST}")"
  kind="$(jq -r ".[$i].install.kind" "${MANIFEST}")"
  slug="$(jq -r ".[$i].install.slug" "${MANIFEST}")"

  archive_url="https://codeload.github.com/${repo}/tar.gz/refs/tags/${version}"
  stage="$(mktemp -d)"
  archive="$(mktemp)"

  echo "Fetching ${repo}@${version}..."
  curl -fSL --connect-timeout 15 --max-time 60 --retry 5 \
    --retry-all-errors --retry-delay 2 --retry-max-time 180 \
    "${archive_url}" \
    -o "${archive}"

  printf '%s  %s\n' "${sha256}" "${archive}" | sha256sum -c -
  tar -xz -C "${stage}" --strip-components=1 -f "${archive}"
  rm -f "${archive}"

  if [[ "${kind}" == "custom_components" ]]; then
    patch_paths=()
    while IFS= read -r patch_file; do
      [[ -n "${patch_file}" ]] || continue
      patch_path="${PATCHES_DIR}/${slug}/${patch_file}"
      echo "Applying patch ${patch_file} to ${slug}"
      patch -p1 -d "${stage}" <"${patch_path}"
      patch_paths+=("${patch_path}")
    done < <(jq -r ".[$i].install.patches // [] | .[]" "${MANIFEST}")

    marker="$(compute_marker "${version}" "${sha256}" "${patch_paths[@]}")"
    target="${OUT_DIR}/custom_components/${slug}"
    cp -r "${stage}/custom_components/${slug}" "${target}"
    printf '%s\n' "${marker}" >"${target}/.installed_version"
  elif [[ "${kind}" == "www_community" ]]; then
    marker="$(compute_marker "${version}" "${sha256}")"
    target="${OUT_DIR}/www/community/${slug}"
    mkdir -p "${target}"
    while IFS= read -r rel_file; do
      [[ -n "${rel_file}" ]] || continue
      base_name="$(basename "${rel_file}")"
      cp "${stage}/${rel_file}" "${target}/${base_name}"
      if [[ "${base_name}" == *.js ]]; then
        gzip -9 -c "${target}/${base_name}" >"${target}/${base_name}.gz"
      fi
    done < <(jq -r ".[$i].install.files[]" "${MANIFEST}")
    printf '%s\n' "${marker}" >"${target}/.installed_version"
  else
    echo "Unsupported install kind: ${kind}" >&2
    exit 1
  fi

  rm -rf "${stage}"
  echo "Staged ${kind}/${slug} (${marker})"
done
