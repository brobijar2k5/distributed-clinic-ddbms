# Hasil Benchmark (isi dari hasil jalan di laptop sendiri)

Perintah tiap skenario: `npx autocannon -c 20 -d 15 <url>`.
Catat **requests/sec** (baris Req/Sec, kolom Avg), **latensi rata-rata**
(baris Latency, kolom Avg), dan **latensi p99** (baris Latency, kolom p99)
dari output autocannon. Jangan mengisi angka sebelum benchmark benar-benar
dijalankan.

| Konfigurasi | Endpoint | Requests/sec | Latensi rata-rata (ms) | Latensi p99 (ms) |
|---|---|---|---|---|
| 1 shard | GET /patients/7 |  |  |  |
| 1 shard | GET /patients |  |  |  |
| 1 shard | GET /medicines |  |  |  |
| 2 shard | GET /patients/7 |  |  |  |
| 2 shard | GET /patients |  |  |  |
| 2 shard | GET /medicines |  |  |  |
| 3 shard | GET /patients/7 |  |  |  |
| 3 shard | GET /patients |  |  |  |
| 3 shard | GET /medicines |  |  |  |

Catatan kondisi pengujian (isi sendiri): spesifikasi laptop, versi Docker,
apakah ada aplikasi berat lain yang berjalan, dan urutan pengujian.
