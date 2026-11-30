#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# MAHI BROWSER — Release Deployment Script & Verification Gate (Block A & D)
#
# Copies verified release binaries and update manifests atomically to VPS:
#   /var/www/mahibrowser/releases/MAHI-Browser-Setup-latest.exe
#   /var/www/mahibrowser/releases/MAHI-Browser-Portable-latest.exe
#   /var/www/mahibrowser/updates/latest.yml (+ optional latest-mac.yml, latest-linux.yml)
#   /var/www/mahibrowser/updates/latest.json
#   /var/www/mahibrowser/updates/MAHI-Browser-Setup-${VERSION}.exe (+ macOS zips / AppImage)
#
# Flags:
#   --verify-only   Skip file copy / SSH transfer and run the strict live endpoint gate
# ==============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

PKG_VERSION="$(grep '"version"' "${ROOT_DIR}/package.json" | head -n 1 | awk -F '"' '{print $4}')"
VERSION="${VERSION:-${PKG_VERSION}}"
REMOTE_HOST="${REMOTE_HOST:-root@mahibrowser.com}"
SSH_PORT="${SSH_PORT:-2222}"
RELEASES_REMOTE_DIR="/var/www/mahibrowser/releases"
UPDATES_REMOTE_DIR="/var/www/mahibrowser/updates"
LOCAL_RELEASE_DIR="${ROOT_DIR}/release"
BASE_URL="${BASE_URL:-https://mahibrowser.com}"

VERIFY_ONLY=0
for arg in "$@"; do
  if [[ "$arg" == "--verify-only" ]]; then
    VERIFY_ONLY=1
  elif [[ "$arg" =~ ^[0-9]+\.[0-9]+\.[0-9]+ ]]; then
    VERSION="$arg"
  fi
done

if [[ ${VERIFY_ONLY} -eq 0 ]]; then
  echo "=== MAHI Browser Release Deploy Harness ==="
  echo "Version: ${VERSION}"
  echo "Remote Host: ${REMOTE_HOST}:${SSH_PORT}"
  echo "Local Directory: ${LOCAL_RELEASE_DIR}"

  # 0. Ensure latest.json exists & run cryptographic manifest verification
  if [[ ! -f "${LOCAL_RELEASE_DIR}/latest.json" ]] && [[ -f "${LOCAL_RELEASE_DIR}/MAHI-Browser-Setup-${VERSION}.exe" ]]; then
    node "${ROOT_DIR}/12_SCRIPTS/generate-release-manifest.cjs" "${LOCAL_RELEASE_DIR}"
  fi
  node "${ROOT_DIR}/12_SCRIPTS/publish-release.cjs" --dir "${LOCAL_RELEASE_DIR}" --version "${VERSION}" >/dev/null

  # 1. Source File Verification
  FILE_SETUP_LATEST="${LOCAL_RELEASE_DIR}/MAHI-Browser-Setup-latest.exe"
  FILE_PORTABLE_LATEST="${LOCAL_RELEASE_DIR}/MAHI-Browser-Portable-latest.exe"
  FILE_LATEST_YML="${LOCAL_RELEASE_DIR}/latest.yml"
  FILE_LATEST_JSON="${LOCAL_RELEASE_DIR}/latest.json"
  FILE_SETUP_VERSIONED="${LOCAL_RELEASE_DIR}/MAHI-Browser-Setup-${VERSION}.exe"
  FILE_PORTABLE_VERSIONED="${LOCAL_RELEASE_DIR}/MAHI-Browser-Portable-${VERSION}.exe"

  MISSING=0
  for f in "${FILE_SETUP_LATEST}" "${FILE_PORTABLE_LATEST}" "${FILE_LATEST_YML}" "${FILE_LATEST_JSON}" "${FILE_SETUP_VERSIONED}"; do
    if [[ ! -f "$f" ]]; then
      echo "[-] ERROR: Missing required release file: $f" >&2
      MISSING=1
    fi
  done

  if [[ ${MISSING} -ne 0 ]]; then
    echo "[-] ABORT: One or more required release files are missing from ${LOCAL_RELEASE_DIR}." >&2
    exit 1
  fi

  echo "[+] All required source files verified."

  # 2. Local SHA-256 calculation
  echo "--- Local File SHA-256 Checksums ---"
  SHA_SETUP_LATEST=$(sha256sum "${FILE_SETUP_LATEST}" | awk '{print $1}')
  SHA_PORTABLE_LATEST=$(sha256sum "${FILE_PORTABLE_LATEST}" | awk '{print $1}')
  SHA_LATEST_YML=$(sha256sum "${FILE_LATEST_YML}" | awk '{print $1}')
  SHA_LATEST_JSON=$(sha256sum "${FILE_LATEST_JSON}" | awk '{print $1}')
  SHA_SETUP_VERSIONED=$(sha256sum "${FILE_SETUP_VERSIONED}" | awk '{print $1}')

  echo "  MAHI-Browser-Setup-latest.exe:    ${SHA_SETUP_LATEST}"
  echo "  MAHI-Browser-Portable-latest.exe: ${SHA_PORTABLE_LATEST}"
  echo "  latest.yml:                       ${SHA_LATEST_YML}"
  echo "  latest.json:                      ${SHA_LATEST_JSON}"
  echo "  MAHI-Browser-Setup-${VERSION}.exe:   ${SHA_SETUP_VERSIONED}"

  # 3. Remote Transfer via SCP (Binaries FIRST, Atomic Manifest Activation LAST)
  echo "--- Transferring release files to ${REMOTE_HOST}:${SSH_PORT} ---"
  ssh -p "${SSH_PORT}" -o BatchMode=yes "${REMOTE_HOST}" "mkdir -p ${RELEASES_REMOTE_DIR} ${UPDATES_REMOTE_DIR}"

  scp -P "${SSH_PORT}" "${FILE_SETUP_VERSIONED}" "${REMOTE_HOST}:${UPDATES_REMOTE_DIR}/MAHI-Browser-Setup-${VERSION}.exe"
  scp -P "${SSH_PORT}" "${FILE_SETUP_LATEST}" "${REMOTE_HOST}:${RELEASES_REMOTE_DIR}/MAHI-Browser-Setup-latest.exe"
  scp -P "${SSH_PORT}" "${FILE_PORTABLE_LATEST}" "${REMOTE_HOST}:${RELEASES_REMOTE_DIR}/MAHI-Browser-Portable-latest.exe"
  if [[ -f "${FILE_PORTABLE_VERSIONED}" ]]; then
    scp -P "${SSH_PORT}" "${FILE_PORTABLE_VERSIONED}" "${REMOTE_HOST}:${UPDATES_REMOTE_DIR}/MAHI-Browser-Portable-${VERSION}.exe"
  fi

  FILE_BLOCKMAP="${LOCAL_RELEASE_DIR}/MAHI-Browser-Setup-${VERSION}.exe.blockmap"
  if [[ -f "${FILE_BLOCKMAP}" ]]; then
    echo "  Transferring blockmap: ${FILE_BLOCKMAP}"
    scp -P "${SSH_PORT}" "${FILE_BLOCKMAP}" "${REMOTE_HOST}:${UPDATES_REMOTE_DIR}/"
  fi

  # Optional macOS & Linux auto-update artifacts (when present in release/)
  for extra_update in \
    "${LOCAL_RELEASE_DIR}"/MAHI-Browser-"${VERSION}"-macOS-*.zip \
    "${LOCAL_RELEASE_DIR}"/MAHI-Browser-"${VERSION}"-macOS-*.zip.blockmap \
    "${LOCAL_RELEASE_DIR}"/MAHI-Browser-"${VERSION}"-macOS-*.dmg \
    "${LOCAL_RELEASE_DIR}"/MAHI-Browser-"${VERSION}"-macOS-*.dmg.blockmap \
    "${LOCAL_RELEASE_DIR}"/MAHI-Browser-"${VERSION}"-Linux-*.AppImage \
    "${LOCAL_RELEASE_DIR}"/MAHI-Browser-"${VERSION}"-Linux-*.deb; do
    if [[ -f "${extra_update}" ]]; then
      scp -P "${SSH_PORT}" "${extra_update}" "${REMOTE_HOST}:${UPDATES_REMOTE_DIR}/"
    fi
  done

  for extra_release in \
    "${LOCAL_RELEASE_DIR}"/MAHI-Browser-"${VERSION}"-macOS-*.dmg \
    "${LOCAL_RELEASE_DIR}"/MAHI-Browser-"${VERSION}"-Linux-*.AppImage \
    "${LOCAL_RELEASE_DIR}"/MAHI-Browser-"${VERSION}"-Linux-*.deb; do
    if [[ -f "${extra_release}" ]]; then
      scp -P "${SSH_PORT}" "${extra_release}" "${REMOTE_HOST}:${RELEASES_REMOTE_DIR}/"
    fi
  done

  # Transfer manifests LAST via .tmp + atomic mv so clients never observe manifest before binaries exist
  scp -P "${SSH_PORT}" "${FILE_LATEST_YML}" "${REMOTE_HOST}:${UPDATES_REMOTE_DIR}/latest.yml.tmp"
  scp -P "${SSH_PORT}" "${FILE_LATEST_JSON}" "${REMOTE_HOST}:${UPDATES_REMOTE_DIR}/latest.json.tmp"
  ATOMIC_MV="mv ${UPDATES_REMOTE_DIR}/latest.yml.tmp ${UPDATES_REMOTE_DIR}/latest.yml && mv ${UPDATES_REMOTE_DIR}/latest.json.tmp ${UPDATES_REMOTE_DIR}/latest.json"

  if [[ -f "${LOCAL_RELEASE_DIR}/latest-mac.yml" ]]; then
    scp -P "${SSH_PORT}" "${LOCAL_RELEASE_DIR}/latest-mac.yml" "${REMOTE_HOST}:${UPDATES_REMOTE_DIR}/latest-mac.yml.tmp"
    ATOMIC_MV="${ATOMIC_MV} && mv ${UPDATES_REMOTE_DIR}/latest-mac.yml.tmp ${UPDATES_REMOTE_DIR}/latest-mac.yml"
  fi
  if [[ -f "${LOCAL_RELEASE_DIR}/latest-linux.yml" ]]; then
    scp -P "${SSH_PORT}" "${LOCAL_RELEASE_DIR}/latest-linux.yml" "${REMOTE_HOST}:${UPDATES_REMOTE_DIR}/latest-linux.yml.tmp"
    ATOMIC_MV="${ATOMIC_MV} && mv ${UPDATES_REMOTE_DIR}/latest-linux.yml.tmp ${UPDATES_REMOTE_DIR}/latest-linux.yml"
  fi

  ssh -p "${SSH_PORT}" -o BatchMode=yes "${REMOTE_HOST}" "${ATOMIC_MV} && chown -R www-data:www-data ${UPDATES_REMOTE_DIR} ${RELEASES_REMOTE_DIR} && chmod 755 ${UPDATES_REMOTE_DIR} ${RELEASES_REMOTE_DIR} && chmod 644 ${UPDATES_REMOTE_DIR}/* ${RELEASES_REMOTE_DIR}/*"

  # 4. Verify Remote SHA-256 Checksums
  echo "--- Remote File SHA-256 Checksums ---"
  REMOTE_SHA_SETUP=$(ssh -p "${SSH_PORT}" -o BatchMode=yes "${REMOTE_HOST}" "sha256sum ${RELEASES_REMOTE_DIR}/MAHI-Browser-Setup-latest.exe" | awk '{print $1}')
  REMOTE_SHA_PORTABLE=$(ssh -p "${SSH_PORT}" -o BatchMode=yes "${REMOTE_HOST}" "sha256sum ${RELEASES_REMOTE_DIR}/MAHI-Browser-Portable-latest.exe" | awk '{print $1}')
  REMOTE_SHA_YML=$(ssh -p "${SSH_PORT}" -o BatchMode=yes "${REMOTE_HOST}" "sha256sum ${UPDATES_REMOTE_DIR}/latest.yml" | awk '{print $1}')
  REMOTE_SHA_JSON=$(ssh -p "${SSH_PORT}" -o BatchMode=yes "${REMOTE_HOST}" "sha256sum ${UPDATES_REMOTE_DIR}/latest.json" | awk '{print $1}')
  REMOTE_SHA_VER=$(ssh -p "${SSH_PORT}" -o BatchMode=yes "${REMOTE_HOST}" "sha256sum ${UPDATES_REMOTE_DIR}/MAHI-Browser-Setup-${VERSION}.exe" | awk '{print $1}')

  if [[ "${SHA_SETUP_LATEST}" != "${REMOTE_SHA_SETUP}" ]] || \
     [[ "${SHA_PORTABLE_LATEST}" != "${REMOTE_SHA_PORTABLE}" ]] || \
     [[ "${SHA_LATEST_YML}" != "${REMOTE_SHA_YML}" ]] || \
     [[ "${SHA_LATEST_JSON}" != "${REMOTE_SHA_JSON}" ]] || \
     [[ "${SHA_SETUP_VERSIONED}" != "${REMOTE_SHA_VER}" ]]; then
    echo "[-] ERROR: Remote checksum mismatch detected!" >&2
    exit 1
  fi

  echo "[+] Integrity verified: All remote files match local SHA-256."
fi

# 5. Strict Live HTTP Endpoint Verification Gate
echo "=== Live HTTP Endpoint Verification Gate ==="
SETUP_URL="${BASE_URL}/download/setup"
PORTABLE_URL="${BASE_URL}/download/portable"
UPDATE_URL="${BASE_URL}/update/latest.yml"
UPDATE_JSON_URL="${BASE_URL}/update/latest.json"

FAILURES=0

SETUP_HEADER=$(curl -sSLI -w "%{http_code}" -o /dev/null "${SETUP_URL}" 2>&1 || echo "000")
SETUP_CL=$(curl -sSLI "${SETUP_URL}" 2>&1 | grep -i "^content-length:" | tail -n 1 | awk '{print $2}' | tr -d '\r\n')
SETUP_CL=${SETUP_CL:-0}

PORTABLE_HEADER=$(curl -sSLI -w "%{http_code}" -o /dev/null "${PORTABLE_URL}" 2>&1 || echo "000")

UPDATE_HEADERS_FULL=$(curl -sS -D - -o /dev/null "${UPDATE_URL}" 2>&1 || echo "")
UPDATE_HEADER=$(echo "${UPDATE_HEADERS_FULL}" | awk '/^HTTP\//{code=$2} END{print code+0}')
UPDATE_CC=$(echo "${UPDATE_HEADERS_FULL}" | grep -i "^cache-control:" | tail -n 1 | tr -d '\r\n')
UPDATE_BODY=$(curl -sSL "${UPDATE_URL}" 2>&1 || echo "")
UPDATE_VERSION=$(echo "${UPDATE_BODY}" | grep "^version:" | head -n 1 | awk '{print $2}' | tr -d '\r\n')
UPDATE_VERSION=${UPDATE_VERSION:-"missing"}

UPDATE_JSON_HEADER=$(curl -sSLI -w "%{http_code}" -o /dev/null "${UPDATE_JSON_URL}" 2>&1 || echo "000")

echo ""
echo "=== Verification Summary ==="
printf "%-25s | %-8s | %-28s | %-12s\n" "Endpoint" "Status" "Details" "Result"
printf "%-25s-+-%-8s-+-%-28s-+-%-12s\n" "-------------------------" "--------" "----------------------------" "------------"

SETUP_RESULT="PASS"
if [[ "${SETUP_HEADER}" != "200" ]]; then
  SETUP_RESULT="FAIL"
  FAILURES=$((FAILURES + 1))
fi
printf "%-25s | %-8s | %-28s | %-12s\n" "/download/setup" "${SETUP_HEADER}" "HTTP 200 Check" "${SETUP_RESULT}"

PORTABLE_RESULT="PASS"
if [[ "${PORTABLE_HEADER}" != "200" ]]; then
  PORTABLE_RESULT="FAIL"
  FAILURES=$((FAILURES + 1))
fi
printf "%-25s | %-8s | %-28s | %-12s\n" "/download/portable" "${PORTABLE_HEADER}" "HTTP 200 Check" "${PORTABLE_RESULT}"

UPDATE_RESULT="PASS"
if [[ "${UPDATE_HEADER}" != "200" ]]; then
  UPDATE_RESULT="FAIL"
  FAILURES=$((FAILURES + 1))
elif [[ "${UPDATE_VERSION}" != "${VERSION}" ]]; then
  UPDATE_RESULT="FAIL (ver mismatch)"
  FAILURES=$((FAILURES + 1))
elif ! echo "${UPDATE_CC}" | grep -qi "no-cache"; then
  UPDATE_RESULT="FAIL (cacheable)"
  FAILURES=$((FAILURES + 1))
fi
printf "%-25s | %-8s | Version: %-19s | %-12s\n" "/update/latest.yml" "${UPDATE_HEADER}" "${UPDATE_VERSION}" "${UPDATE_RESULT}"

JSON_RESULT="PASS"
if [[ "${UPDATE_JSON_HEADER}" != "200" ]]; then
  JSON_RESULT="FAIL"
  FAILURES=$((FAILURES + 1))
fi
printf "%-25s | %-8s | %-28s | %-12s\n" "/update/latest.json" "${UPDATE_JSON_HEADER}" "HTTP 200 Check" "${JSON_RESULT}"

YML_SHA512=$(echo "${UPDATE_BODY}" | grep -E "sha512:" | head -n 1 | awk '{print $2}' | tr -d '\r\n')
LIVE_SHA512=$(curl -sSL "${SETUP_URL}" | openssl dgst -sha512 -binary | openssl base64 -A 2>/dev/null || echo "error")
SHA512_RESULT="PASS"
if [[ -z "${YML_SHA512}" ]] || [[ "${YML_SHA512}" != "${LIVE_SHA512}" ]]; then
  SHA512_RESULT="FAIL (mismatch)"
  FAILURES=$((FAILURES + 1))
fi
printf "%-25s | %-8s | %-28s | %-12s\n" "SHA-512 Integrity" "-" "Live SHA512 == latest.yml" "${SHA512_RESULT}"

SIZE_RESULT="PASS"
if (( SETUP_CL <= 250000000 )); then
  SIZE_RESULT="FAIL (<=250MB)"
  FAILURES=$((FAILURES + 1))
fi
printf "%-25s | %-8s | %-28s | %-12s\n" "Binary Size (>250MB)" "-" "${SETUP_CL} bytes" "${SIZE_RESULT}"

BLOCKMAP_URL="${BASE_URL}/update/MAHI-Browser-Setup-${VERSION}.exe.blockmap"
BLOCKMAP_HEADER=$(curl -sSLI -w "%{http_code}" -o /dev/null "${BLOCKMAP_URL}" 2>&1 || echo "000")
BLOCKMAP_RESULT="PASS"
if [[ "${BLOCKMAP_HEADER}" != "200" ]]; then
  BLOCKMAP_RESULT="NOTICE (${BLOCKMAP_HEADER})"
fi
printf "%-25s | %-8s | %-28s | %-12s\n" "Blockmap (${VERSION})" "${BLOCKMAP_HEADER}" "Blockmap HTTP Status" "${BLOCKMAP_RESULT}"
echo "--------------------------------------------------------------------------------"

if [[ ${FAILURES} -gt 0 ]]; then
  echo "[-] VERIFICATION GATE FAILED: ${FAILURES} check(s) did not meet requirements." >&2
  exit 1
fi

echo "[✓] ALL CHECKS PASSED: Production release endpoints verified live."
