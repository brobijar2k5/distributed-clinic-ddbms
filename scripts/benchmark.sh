#!/usr/bin/env bash
# Benchmark autocannon untuk satu konfigurasi shard.
# Pemakaian (dari folder project, aplikasi harus sudah jalan dan sudah di-seed):
#   bash scripts/benchmark.sh 3shard
#   bash scripts/benchmark.sh 2shard
#   bash scripts/benchmark.sh 1shard
# Hasil mentah disimpan ke results/. Angka requests/sec, latensi rata-rata,
# dan latensi p99 dibaca dari output autocannon lalu dicatat manual ke
# results/TEMPLATE.md (atau tabel di laporan).
set -euo pipefail

LABEL="${1:-3shard}"
mkdir -p results

for endpoint in "patients/7" "patients" "medicines"; do
  safe_name="$(echo "$endpoint" | tr '/' '-')"
  echo "=== Benchmark $LABEL : GET /$endpoint ==="
  npx --yes autocannon -c 20 -d 15 "http://localhost:3000/$endpoint" \
    | tee "results/benchmark-${LABEL}-${safe_name}.txt"
  echo
done

echo "Selesai. Hasil mentah ada di folder results/ dengan label ${LABEL}."
echo "Catat requests/sec, latensi rata-rata (Avg), dan latensi p99 ke tabel hasil."
