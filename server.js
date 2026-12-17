'use strict';

const path = require('path');
const express = require('express');
const { Pool } = require('pg');

const PORT = Number(process.env.PORT || 3000);
const SHARD_COUNT = Number(process.env.SHARD_COUNT || 3);

// Satu connection pool untuk setiap shard.
const pools = [];
for (let i = 0; i < SHARD_COUNT; i += 1) {
  pools.push(new Pool({
    host: process.env[`DB_HOST_${i + 1}`] || `shard${i + 1}`,
    port: 5432,
    user: process.env.DB_USER || 'clinic',
    password: process.env.DB_PASSWORD || 'clinicpass',
    database: process.env.DB_NAME || 'clinicdb',
    max: 10,
    connectionTimeoutMillis: 2000,
    query_timeout: 3000,
  }));
}

// Kunci shard: patient_id. Shard pemilik = patient_id mod jumlah shard.
// Contoh 3 shard: pasien 7 -> 7 mod 3 = 1 -> shard2 (indeks mulai dari 0).
function shardIndexFor(id) {
  return ((Number(id) % SHARD_COUNT) + SHARD_COUNT) % SHARD_COUNT;
}

function shardName(index) {
  return `shard${index + 1}`;
}

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

function asyncRoute(handler) {
  return (req, res) => {
    handler(req, res).catch((err) => {
      console.error(err);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Terjadi kesalahan di server', detail: err.message });
      }
    });
  };
}

// Jalankan query yang sama ke semua shard, kumpulkan yang berhasil dan yang gagal.
async function queryAllShards(sql, params = []) {
  const settled = await Promise.allSettled(pools.map((pool) => pool.query(sql, params)));
  const ok = [];
  const down = [];
  settled.forEach((result, index) => {
    if (result.status === 'fulfilled') {
      ok.push({ shard: shardName(index), rows: result.value.rows });
    } else {
      down.push(shardName(index));
    }
  });
  return { ok, down };
}

// --- Health: shard mana yang hidup, mana yang mati ---
app.get('/health', asyncRoute(async (req, res) => {
  const { ok, down } = await queryAllShards('SELECT 1 AS ok');
  const upNames = ok.map((item) => item.shard);
  res.json({
    status: down.length === 0 ? 'ok' : 'degraded',
    shardCount: SHARD_COUNT,
    shardsUp: upNames.length,
    shardsDown: down,
    shards: pools.map((_, index) => ({
      name: shardName(index),
      status: upNames.includes(shardName(index)) ? 'up' : 'down',
    })),
  });
}));

// --- Query satu shard: pasien tertentu langsung ke shard pemiliknya ---
app.get('/patients/:id', asyncRoute(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'id pasien harus bilangan bulat positif' });
  }
  const index = shardIndexFor(id);
  let result;
  try {
    result = await pools[index].query('SELECT * FROM patients WHERE id = $1', [id]);
  } catch (err) {
    return res.status(503).json({
      error: `Shard pemilik pasien ${id} (${shardName(index)}) sedang tidak bisa dihubungi`,
      shard: shardName(index),
    });
  }
  if (result.rows.length === 0) {
    return res.status(404).json({ error: `Pasien ${id} tidak ditemukan`, shard: shardName(index) });
  }
  return res.json({ shard: shardName(index), patient: result.rows[0] });
}));

// --- Scatter-gather: daftar pasien dari semua shard lalu digabung ---
app.get('/patients', asyncRoute(async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit || 50), 1), 500);
  const { ok, down } = await queryAllShards(
    'SELECT * FROM patients ORDER BY id LIMIT $1',
    [limit],
  );
  const patients = ok
    .flatMap((item) => item.rows.map((row) => ({ ...row, shard: item.shard })))
    .sort((a, b) => a.id - b.id)
    .slice(0, limit);
  res.json({
    count: patients.length,
    partial: down.length > 0,
    shardsDown: down,
    warning: down.length > 0
      ? `Hasil parsial: ${down.join(', ')} tidak bisa dihubungi, pasien di shard itu tidak tampil`
      : null,
    patients,
  });
}));

// --- Data referensi hasil replikasi: cukup baca dari shard pertama yang hidup ---
async function replicatedList(table, res) {
  for (let index = 0; index < pools.length; index += 1) {
    try {
      const result = await pools[index].query(`SELECT * FROM ${table} ORDER BY id`);
      return res.json({ sourceShard: shardName(index), count: result.rows.length, items: result.rows });
    } catch (err) {
      // Shard ini mati, coba shard berikutnya karena datanya tereplikasi.
    }
  }
  return res.status(503).json({ error: 'Semua shard tidak bisa dihubungi' });
}

app.get('/medicines', asyncRoute(async (req, res) => replicatedList('medicines', res)));
app.get('/doctors', asyncRoute(async (req, res) => replicatedList('doctors', res)));
app.get('/clinics', asyncRoute(async (req, res) => replicatedList('clinics', res)));

// --- Agregasi lintas shard: hitung per shard, lalu jumlahkan di aplikasi ---
app.get('/stats/summary', asyncRoute(async (req, res) => {
  const sql = `
    SELECT
      (SELECT COUNT(*) FROM patients) AS patients,
      (SELECT COUNT(*) FROM appointments WHERE status = 'BOOKED') AS booked_appointments,
      (SELECT COUNT(*) FROM medical_records) AS medical_records,
      (SELECT COALESCE(SUM(amount), 0) FROM billings WHERE status = 'PAID') AS revenue
  `;
  const { ok, down } = await queryAllShards(sql);
  const total = { patients: 0, bookedAppointments: 0, medicalRecords: 0, revenue: 0 };
  const perShard = ok.map((item) => {
    const row = item.rows[0];
    total.patients += Number(row.patients);
    total.bookedAppointments += Number(row.booked_appointments);
    total.medicalRecords += Number(row.medical_records);
    total.revenue += Number(row.revenue);
    return {
      shard: item.shard,
      patients: Number(row.patients),
      bookedAppointments: Number(row.booked_appointments),
      medicalRecords: Number(row.medical_records),
      revenue: Number(row.revenue),
    };
  });
  res.json({
    partial: down.length > 0,
    shardsDown: down,
    warning: down.length > 0
      ? `Angka parsial: ${down.join(', ')} tidak ikut terhitung`
      : null,
    total,
    perShard,
  });
}));

// --- Riwayat janji temu satu pasien (satu shard, sama dengan shard pasiennya) ---
app.get('/appointments/patient/:id', asyncRoute(async (req, res) => {
  const id = Number(req.params.id);
  const index = shardIndexFor(id);
  try {
    const result = await pools[index].query(
      'SELECT * FROM appointments WHERE patient_id = $1 ORDER BY id',
      [id],
    );
    return res.json({ shard: shardName(index), count: result.rows.length, appointments: result.rows });
  } catch (err) {
    return res.status(503).json({
      error: `Shard pemilik pasien ${id} (${shardName(index)}) sedang tidak bisa dihubungi`,
      shard: shardName(index),
    });
  }
}));

// --- Transaksi lintas shard dengan Saga ---
// Langkah 1: buat janji temu (PENDING) di shard pemilik pasien.
// Langkah 2: kurangi stok obat di shard pemilik medicine_id.
// Langkah 3: tandai janji temu BOOKED + buat tagihan di shard pasien.
// Jika langkah 2 gagal (stok kurang, shard obat mati, atau forceFail=true
// untuk keperluan pengujian), kompensasinya: janji temu dibatalkan
// (status CANCELLED) di shard pasien.
app.post('/appointments/book', asyncRoute(async (req, res) => {
  const patientId = Number(req.body.patient_id);
  const doctorId = Number(req.body.doctor_id || 1);
  const clinicId = Number(req.body.clinic_id || 1);
  const medicineId = Number(req.body.medicine_id);
  const quantity = Number(req.body.quantity || 1);
  const forceFail = req.body.forceFail === true;

  if (!Number.isInteger(patientId) || patientId <= 0
      || !Number.isInteger(medicineId) || medicineId <= 0
      || !Number.isInteger(quantity) || quantity <= 0) {
    return res.status(400).json({ error: 'patient_id, medicine_id, dan quantity harus bilangan bulat positif' });
  }

  const patientShard = shardIndexFor(patientId);
  const medicineShard = shardIndexFor(medicineId);

  // Langkah 1: janji temu PENDING di shard pasien.
  let appointment;
  try {
    const inserted = await pools[patientShard].query(
      `INSERT INTO appointments (patient_id, doctor_id, clinic_id, medicine_id, quantity, status)
       VALUES ($1, $2, $3, $4, $5, 'PENDING') RETURNING *`,
      [patientId, doctorId, clinicId, medicineId, quantity],
    );
    appointment = inserted.rows[0];
  } catch (err) {
    return res.status(503).json({
      error: `Langkah 1 Saga gagal: shard pasien (${shardName(patientShard)}) tidak bisa dihubungi atau data tidak valid`,
      detail: err.message,
    });
  }

  // Kompensasi Saga: batalkan janji temu yang sudah terlanjur dibuat.
  async function compensate(reason) {
    await pools[patientShard].query(
      "UPDATE appointments SET status = 'CANCELLED' WHERE id = $1",
      [appointment.id],
    );
    return res.status(409).json({
      error: reason,
      saga: 'compensated',
      compensation: `Janji temu ${appointment.id} di ${shardName(patientShard)} dibatalkan (status CANCELLED)`,
      patientShard: shardName(patientShard),
      medicineShard: shardName(medicineShard),
      appointmentId: appointment.id,
    });
  }

  // Langkah 2: reservasi stok obat di shard pemilik obat.
  if (forceFail) {
    return compensate('Langkah 2 Saga sengaja digagalkan (forceFail=true) untuk pengujian kompensasi');
  }
  let reserved;
  try {
    reserved = await pools[medicineShard].query(
      'UPDATE medicine_stock SET stock = stock - $2 WHERE medicine_id = $1 AND stock >= $2 RETURNING stock',
      [medicineId, quantity],
    );
  } catch (err) {
    return compensate(`Langkah 2 Saga gagal: shard obat (${shardName(medicineShard)}) tidak bisa dihubungi`);
  }
  if (reserved.rows.length === 0) {
    return compensate(`Langkah 2 Saga gagal: stok obat ${medicineId} tidak cukup untuk ${quantity} unit`);
  }

  // Langkah 3: finalisasi di shard pasien.
  const updated = await pools[patientShard].query(
    "UPDATE appointments SET status = 'BOOKED' WHERE id = $1 RETURNING *",
    [appointment.id],
  );
  const priceResult = await pools[patientShard].query(
    'SELECT price FROM medicines WHERE id = $1',
    [medicineId],
  );
  const amount = Number(priceResult.rows[0].price) * quantity + 50000; // biaya konsultasi tetap
  await pools[patientShard].query(
    "INSERT INTO billings (patient_id, amount, status) VALUES ($1, $2, 'PAID')",
    [patientId, amount],
  );

  return res.status(201).json({
    saga: 'committed',
    crossShard: patientShard !== medicineShard,
    patientShard: shardName(patientShard),
    medicineShard: shardName(medicineShard),
    remainingStock: reserved.rows[0].stock,
    billingAmount: amount,
    appointment: updated.rows[0],
  });
}));

app.listen(PORT, () => {
  console.log(`Aplikasi klinik berjalan di http://localhost:${PORT} dengan ${SHARD_COUNT} shard`);
});
