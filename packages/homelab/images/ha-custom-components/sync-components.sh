#!/bin/sh
# Sync pre-baked Home Assistant custom components and frontend plugins into the
# mounted HA /config PVC, and prune any undeclared or retired HACS artifacts.
set -eu

CONFIG_DIR="${1:-/config}"

mkdir -p "${CONFIG_DIR}/custom_components"
for src in /components/custom_components/*/; do
  [ -d "${src}" ] || continue
  slug="$(basename "${src}")"
  target="${CONFIG_DIR}/custom_components/${slug}"
  expected="$(cat "${src}/.installed_version")"
  if [ -f "${target}/.installed_version" ] && [ "$(cat "${target}/.installed_version")" = "${expected}" ]; then
    echo "${slug} already up to date (${expected})"
  else
    rm -rf "${target}"
    cp -R "${src}" "${target}"
    echo "installed custom_components/${slug} (${expected})"
  fi
done

for dir in "${CONFIG_DIR}"/custom_components/*/; do
  [ -d "${dir}" ] || continue
  slug="$(basename "${dir}")"
  if [ "${slug}" = "hacs" ] || [ ! -d "/components/custom_components/${slug}" ]; then
    echo "pruning undeclared custom_components/${slug}"
    rm -rf "${dir}"
  fi
done

mkdir -p "${CONFIG_DIR}/www/community"
for src in /components/www/community/*/; do
  [ -d "${src}" ] || continue
  slug="$(basename "${src}")"
  target="${CONFIG_DIR}/www/community/${slug}"
  expected="$(cat "${src}/.installed_version")"
  if [ -f "${target}/.installed_version" ] && [ "$(cat "${target}/.installed_version")" = "${expected}" ]; then
    echo "${slug} already up to date (${expected})"
  else
    rm -rf "${target}"
    cp -R "${src}" "${target}"
    echo "installed www/community/${slug} (${expected})"
  fi
done

for dir in "${CONFIG_DIR}"/www/community/*/; do
  [ -d "${dir}" ] || continue
  slug="$(basename "${dir}")"
  if [ ! -d "/components/www/community/${slug}" ]; then
    echo "pruning undeclared www/community/${slug}"
    rm -rf "${dir}"
  fi
done

# HACS is fully retired -- nothing installs through it anymore. Remove its
# state files so a stale hacs.repositories doesn't mislead anyone reading
# .storage, and so HACS's own config entry (if still registered) has
# nothing to reconcile against on next HA restart.
rm -f "${CONFIG_DIR}/.storage/hacs.critical"
rm -f "${CONFIG_DIR}/.storage/hacs.data"
rm -f "${CONFIG_DIR}/.storage/hacs.hacs"
rm -f "${CONFIG_DIR}/.storage/hacs.repositories"

echo "ha-custom-components sync complete"
