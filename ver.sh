#!/usr/bin/env bash
# Tăng version app desktop: ./ver.sh 0.1.1
# Xem version hiện tại:    ./ver.sh -v
# Sửa tauri.conf.json + Cargo.toml (+ Cargo.lock) cho khớp nhau.
set -euo pipefail
cd "$(dirname "$0")/app-desktop/src-tauri"

cur=$(perl -ne 'print $1 if /^\s*"version":\s*"([^"]+)"/' tauri.conf.json | head -c 40)
if [[ "${1:-}" == "-v" || "${1:-}" == "--version" ]]; then echo "$cur"; exit 0; fi

new="${1:-}"
if [[ ! "$new" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Cách dùng: ver.sh X.Y.Z   (ví dụ: ver.sh 0.1.1)  |  ver.sh -v: xem version hiện tại" >&2
  exit 1
fi

old="$cur"
echo "Version hiện tại: $old -> mới: $new"
if [[ "$old" == "$new" ]]; then echo "Trùng version cũ, không làm gì." >&2; exit 1; fi

# chỉ thay dòng version đầu tiên của mỗi file (không đụng version của thư viện)
perl -0pi -e 's/("version":\s*")[^"]+(")/${1}'"$new"'${2}/' tauri.conf.json
perl -0pi -e 's/^(version\s*=\s*")[^"]+(")/${1}'"$new"'${2}/m' Cargo.toml
# Cargo.lock: chỉ gói bubu-desktop
perl -0pi -e 's/(name = "bubu-desktop"\nversion = ")[^"]+(")/${1}'"$new"'${2}/' Cargo.lock

grep -n '"version"' tauri.conf.json | head -1
grep -n '^version' Cargo.toml | head -1
echo "Xong. Tiếp theo: commit, merge vào main, chạy workflow Build BuDu."
