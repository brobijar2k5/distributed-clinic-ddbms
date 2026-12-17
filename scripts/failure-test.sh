#!/usr/bin/env bash
# Uji kegagalan node pada konfigurasi 3 shard (docker-compose.yml).
# Script ini mematikan shard2, menunjukkan perilaku aplikasi saat degraded,
# lalu menyalakan shard2 lagi. Pasien 7 pemiliknya shard2 (7 mod 3 = 1),
# pasien 8 pemiliknya shard3 (8 mod 3 = 2).
set -uo pipefail

restart_shard2() {
  echo
  echo "=== Menyalakan shard2 lagi ==="
  docker compose start shard2
}
trap restart_shard2 EXIT

echo "=== Kondisi awal: semua shard hidup ==="
curl -s http://localhost:3000/health
echo

echo "=== Mematikan shard2 ==="
docker compose stop shard2
sleep 2

echo "=== Health saat shard2 mati (status degraded) ==="
curl -s http://localhost:3000/health
echo

echo "=== Scatter-gather GET /patients (hasil parsial + warning) ==="
curl -s "http://localhost:3000/patients?limit=5"
echo

echo "=== Query satu shard ke pasien 7 di shard2 yang mati (harus error 503) ==="
curl -s -w "\nHTTP %{http_code}\n" http://localhost:3000/patients/7
echo

echo "=== Query satu shard ke pasien 8 di shard3 yang hidup (harus berhasil) ==="
curl -s -w "\nHTTP %{http_code}\n" http://localhost:3000/patients/8
echo

echo "=== Agregasi lintas shard saat degraded (angka parsial + warning) ==="
curl -s http://localhost:3000/stats/summary
echo

echo "=== Data replikasi GET /medicines (tetap jalan dari shard lain) ==="
curl -s http://localhost:3000/medicines | head -c 300
echo
