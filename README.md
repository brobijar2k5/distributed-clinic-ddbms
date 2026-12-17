# Sistem Informasi Klinik — Database Terdistribusi 3 Shard

Aplikasi web klinik sederhana (Node.js + Express) dengan database PostgreSQL
yang tersebar di **3 shard**, dijalankan dengan Docker Compose. Dashboard
menampilkan status shard, ringkasan agregasi lintas shard, daftar pasien hasil
scatter-gather, dan form pembuatan janji temu dengan transaksi Saga lintas
shard.


## Cara menjalankan di WSL

Syarat: WSL2 jalan dan Docker bisa dipanggil dari terminal WSL
(`docker --version` dan `docker compose version` berhasil). Kalau Docker
Desktop yang dipakai, aktifkan integrasi WSL untuk distro yang digunakan
(Settings → Resources → WSL Integration), lalu buka terminal WSL baru.

```bash
# 1. Ekstrak ZIP, lalu masuk folder project.
#    Sebaiknya project ditaruh di home Linux (~/), bukan di /mnt/c,
#    supaya akses file dan Docker lebih cepat.
cd ~
unzip distributed-clinic-ddbms-byzar.zip
cd distributed-clinic-ddbms-byzar

# 2. Jalankan 3 shard + aplikasi.
docker compose up --build -d

# 3. Cek semua container jalan dan shard sehat.
docker compose ps

# 4. Isi data contoh (3.000 pasien tersebar ke shard, data referensi
#    tereplikasi). Seed aman dijalankan ulang.
docker compose exec app node seed.js

# 5. Cek kesehatan shard.
curl http://localhost:3000/health
```

Lalu buka dashboard di browser Windows: **http://localhost:3000**

Menghentikan aplikasi:

```bash
docker compose down        # container berhenti, data di volume tetap ada
docker compose down -v     # sekalian menghapus volume/data shard
```

Port yang dipakai: aplikasi `3000`, shard1 `5541`, shard2 `5542`,
shard3 `5543` (port host untuk akses psql dari luar container bila perlu).

## Endpoint

| Method & path | Jenis query | Keterangan |
|---|---|---|
| `GET /health` | — | Status tiap shard: `ok` atau `degraded`, shard mana yang mati |
| `GET /patients/7` | Satu shard | Pasien 7 langsung diambil dari shard pemiliknya |
| `GET /patients?limit=50` | Scatter-gather | Daftar pasien dari semua shard, digabung dan diurutkan |
| `GET /medicines` | Replikasi | Katalog obat dibaca dari shard pertama yang hidup |
| `GET /doctors`, `GET /clinics` | Replikasi | Data referensi lain |
| `GET /stats/summary` | Agregasi lintas shard | Total pasien, janji temu, rekam medis, pendapatan dari semua shard |
| `GET /appointments/patient/7` | Satu shard | Riwayat janji temu pasien 7 |
| `POST /appointments/book` | Saga lintas shard | Buat janji temu + reservasi stok obat, dengan kompensasi bila gagal |

Contoh Saga berhasil (konfigurasi 3 shard: pasien 7 di shard2, stok obat 2
di shard3, jadi ini benar-benar lintas shard):

```bash
curl -X POST http://localhost:3000/appointments/book \
  -H "Content-Type: application/json" \
  -d '{"patient_id":7,"doctor_id":1,"clinic_id":1,"medicine_id":2,"quantity":1}'
```

Contoh Saga gagal dengan kompensasi (langkah reservasi sengaja digagalkan
untuk pengujian; janji temu yang sudah dibuat dibatalkan kembali):

```bash
curl -X POST http://localhost:3000/appointments/book \
  -H "Content-Type: application/json" \
  -d '{"patient_id":7,"doctor_id":1,"clinic_id":1,"medicine_id":2,"quantity":1,"forceFail":true}'
```

Kegagalan juga terjadi secara alami bila stok obat tidak cukup
(`quantity` lebih besar dari stok) atau shard pemilik stok obat mati.

## Strategi fragmentasi dan alokasi

Kunci shard utama adalah **`patient_id`**, dengan aturan alokasi
`shard = patient_id mod jumlah_shard`. Alasannya: pola akses klinik hampir
selalu berpusat pada satu pasien (profil, riwayat janji temu, rekam medis,
tagihan), jadi semua data milik satu pasien ditaruh di shard yang sama agar
query per pasien cukup menyentuh satu shard dan tidak perlu join lintas
shard. Pembagian modulo membuat jumlah pasien per shard seimbang karena ID
pasien berurutan.

| Tabel | Strategi | Kunci / alasan |
|---|---|---|
| `patients` | Fragmentasi horizontal (sharding) | `patient_id mod N` — data inti per pasien |
| `appointments` | Sharding mengikuti pasien | `patient_id` — riwayat janji temu satu pasien satu shard |
| `medical_records` | Sharding mengikuti pasien | `patient_id` — rekam medis tidak terpisah dari pasiennya |
| `billings` | Sharding mengikuti pasien | `patient_id` — tagihan per pasien |
| `medicine_stock` | Sharding mengikuti obat | `medicine_id mod N` — stok adalah sumber daya yang diperebutkan, satu baris stok hanya boleh diubah di satu shard agar tidak ada dua versi stok |
| `clinics` | Replikasi ke semua shard | Data referensi kecil, jarang berubah, sering dibaca |
| `doctors` | Replikasi ke semua shard | Data referensi, dibutuhkan untuk validasi janji temu di shard mana pun |
| `medicines` | Replikasi ke semua shard | Katalog obat (nama, harga); yang di-shard hanya stoknya |

Konsekuensi yang perlu disadari: karena `medicine_stock` di-shard dengan
kunci berbeda (`medicine_id`), transaksi "buat janji temu + kurangi stok"
sering menyentuh dua shard berbeda — inilah yang ditangani Saga. Data
replikasi bersifat baca-saja dari sisi aplikasi; kalau katalog obat berubah,
perubahan harus disebarkan ke semua shard (di project ini lewat seed ulang).

## Transaksi lintas shard (Saga)

`POST /appointments/book` menjalankan Saga orkestrasi tiga langkah:

1. Buat janji temu berstatus `PENDING` di shard pemilik pasien.
2. Kurangi stok obat di shard pemilik `medicine_id`
   (`UPDATE ... WHERE stock >= quantity`, jadi stok tidak bisa minus).
3. Tandai janji temu `BOOKED` dan buat tagihan di shard pasien.

Bila langkah 2 gagal (stok kurang, shard obat mati, atau `forceFail`),
kompensasinya adalah membatalkan janji temu di langkah 1
(status menjadi `CANCELLED`), dan API mengembalikan HTTP 409 beserta
penjelasan kompensasinya. Saga dipilih dibanding 2PC karena lebih sederhana
dan tidak mengunci baris di dua shard selama transaksi berjalan; harganya,
konsistensi bersifat *eventual* — sesaat ada janji temu `PENDING` yang
terlihat sebelum final.

## Pengujian kegagalan node

Dengan konfigurasi 3 shard berjalan dan sudah di-seed:

```bash
bash scripts/failure-test.sh
```

Script mematikan `shard2`, lalu menunjukkan: `/health` menjadi `degraded`,
scatter-gather `GET /patients` tetap mengembalikan hasil parsial dengan
`warning`, query pasien 7 (pemiliknya shard2) gagal dengan error 503 yang
jelas, query pasien 8 (shard3) tetap berhasil, agregasi menjadi parsial,
dan data replikasi `/medicines` tetap bisa dibaca. Di akhir script shard2
dinyalakan lagi. Bisa juga manual:

```bash
docker compose stop shard2
curl http://localhost:3000/health
curl "http://localhost:3000/patients?limit=5"
curl http://localhost:3000/patients/7
docker compose start shard2
```

Catat hasil pengamatan sendiri (screenshot/output) untuk laporan; jangan
mengarang hasil yang belum dijalankan.

## Analisis CAP / PACELC per fitur

Kerangka analisis untuk diisi/disesuaikan dengan hasil pengamatan sendiri:

| Fitur | Saat partisi/kegagalan (CAP) | Else: latensi vs konsistensi (PACELC) | Penjelasan singkat |
|---|---|---|---|
| `GET /patients/:id` (satu shard) | CP untuk pasien di shard mati: memilih error 503 daripada data basi/salah | Konsistensi diutamakan, latensi rendah karena satu shard | Data pasien hanya ada di satu shard, tidak ada salinan untuk dibaca |
| `GET /patients` (scatter-gather) | AP: tetap tersedia dengan hasil parsial + warning | Latensi diutamakan; kelengkapan dikorbankan saat ada shard mati | Daftar pasien tidak kritis harus lengkap sesaat itu juga |
| `GET /stats/summary` (agregasi) | AP: angka parsial + warning | Latensi diutamakan atas ketepatan sesaat | Laporan ringkasan boleh tertinggal, asal diberi tanda parsial |
| `GET /medicines` (replikasi) | AP: dibaca dari shard mana pun yang hidup | Latensi rendah, konsistensi katalog eventual | Katalog jarang berubah, salinan di shard lain cukup |
| `POST /appointments/book` (Saga) | Konsistensi stok dijaga (stok tidak minus); ketersediaan turun bila shard pasien/obat mati karena Saga dikompensasi | Konsistensi akhir (eventual) demi tidak mengunci dua shard | Janji temu bisa sesaat `PENDING`/`CANCELLED`, tetapi stok dan janji temu tidak pernah sama-sama "berhasil setengah" |

Inti trade-off-nya: fitur baca massal memilih ketersediaan (AP), sedangkan
data per pasien dan stok obat memilih konsistensi (CP) karena kesalahan di
sana berdampak langsung (rekam medis salah, stok minus).

## Benchmark autocannon

Tiga skenario, masing-masing `npx autocannon -c 20 -d 15`:

```bash
npx autocannon -c 20 -d 15 http://localhost:3000/patients/7   # satu shard
npx autocannon -c 20 -d 15 http://localhost:3000/patients     # scatter-gather
npx autocannon -c 20 -d 15 http://localhost:3000/medicines    # replikasi
```

atau sekaligus dengan script (hasil mentah tersimpan di `results/`):

```bash
bash scripts/benchmark.sh 3shard
```

Bandingkan tiga konfigurasi. **Setiap pindah konfigurasi, seed ulang** agar
jumlah data sama dan pembagian shard sesuai konfigurasi:

```bash
# 1 shard
docker compose down
docker compose -f docker-compose.1shard.yml up --build -d
docker compose -f docker-compose.1shard.yml exec app node seed.js
bash scripts/benchmark.sh 1shard
docker compose -f docker-compose.1shard.yml down

# 2 shard
docker compose -f docker-compose.2shard.yml up --build -d
docker compose -f docker-compose.2shard.yml exec app node seed.js
bash scripts/benchmark.sh 2shard
docker compose -f docker-compose.2shard.yml down

# Kembali ke 3 shard
docker compose up --build -d
docker compose exec app node seed.js
bash scripts/benchmark.sh 3shard
```

Catat **requests/sec**, **latensi rata-rata**, dan **latensi p99** tiap
skenario ke tabel di `results/TEMPLATE.md`. Syarat benchmark dari terminal
WSL: Node.js/npx tersedia di WSL (`node --version`). Interpretasi hasil
tulis dari angka yang benar-benar keluar — misalnya apakah scatter-gather
melambat saat shard bertambah di satu laptop yang sama (semua shard berbagi
CPU yang sama), dan apa manfaat sharding selain kecepatan mentah
(pembagian data, isolasi kegagalan, potensi scale-out ke mesin terpisah).

## Struktur project

```
.
├── docker-compose.yml            # konfigurasi utama 3 shard
├── docker-compose.1shard.yml     # pembanding benchmark 1 shard
├── docker-compose.2shard.yml     # pembanding benchmark 2 shard
├── Dockerfile                    # image aplikasi Node.js
├── package.json
├── server.js                     # API + routing shard + Saga
├── seed.js                       # data sintetis deterministik
├── db/init.sql                   # skema yang dipasang di setiap shard
├── public/index.html             # dashboard
├── scripts/benchmark.sh          # benchmark autocannon 3 endpoint
├── scripts/failure-test.sh       # uji kegagalan shard2
└── results/TEMPLATE.md           # tabel hasil benchmark (diisi sendiri)
```

## Batasan yang disadari

- Semua shard berjalan di satu laptop lewat Docker, jadi ini simulasi
  distribusi: kegagalan node disimulasikan dengan mematikan container.
- Replikasi data referensi dilakukan saat seed, bukan replikasi streaming
  antar-PostgreSQL.
- ID janji temu (`appointments.id`) unik per shard, bukan global.
- Kredensial database di file compose hanya untuk latihan lokal.


## Identitas

- Nama: Abyzar Ghifari
- NIM: 2330511011
- Kelas: 7A
- Mata kuliah: Komputasi Paralel dan Terdistribusi
- Dosen pengampu: Asril Adi Sunarto, S.T., M.Kom.

## Ringkasan hasil pengujian

Seed 3.000 pasien tersebar rata 1.000 pasien per shard pada konfigurasi 3 shard. Query satu shard pasien 7 terbaca dari shard2, scatter-gather dan agregasi lintas shard menghasilkan total 3.000 pasien, 6.000 janji temu, dan pendapatan Rp1.020.000.000. Transaksi Saga lintas shard berhasil (janji temu BOOKED) dan kompensasinya terbukti saat langkah reservasi digagalkan (janji temu CANCELLED). Saat shard2 dimatikan, status menjadi degraded 2/3, query pasien milik shard2 ditolak HTTP 503, sedangkan scatter-gather, agregasi parsial, dan katalog obat replika tetap tersedia.

Benchmark autocannon `-c 20 -d 15` (requests/sec, latensi rata-rata ms, p99 ms):

| Konfigurasi | GET /patients/7 | GET /patients | GET /medicines |
| --- | --- | --- | --- |
| 3 shard | 1950.14, 9.75, 25 | 531.47, 37.08, 73 | 1877.2, 10.15, 18 |
| 2 shard | 2403.94, 7.82, 19 | 762.74, 25.7, 39 | 2039.74, 9.3, 16 |
| 1 shard | 2446, 7.68, 16 | 1024.2, 19.01, 30 | 2075.54, 9.14, 16 |

Di satu laptop, konfigurasi 1 shard tercepat karena semua shard berbagi CPU yang sama dan scatter-gather menambah biaya koordinasi. Manfaat sharding pada sistem ini adalah pembagian data, isolasi kegagalan, dan kesiapan scale-out ke mesin terpisah. Output mentah benchmark ada di folder `results/`.
