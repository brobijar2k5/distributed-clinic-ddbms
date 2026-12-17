'use strict';

// Seed data sintetis klinik. Deterministik: setiap dijalankan hasilnya sama.
// Jalankan di dalam container app:  docker compose exec app node seed.js
// Seed mengosongkan tabel dulu, jadi aman dijalankan ulang setiap pindah
// konfigurasi 1 / 2 / 3 shard.

const { Pool } = require('pg');

const SHARD_COUNT = Number(process.env.SHARD_COUNT || 3);
const TOTAL_PATIENTS = 3000;
const TOTAL_APPOINTMENTS = 6000;
const TOTAL_RECORDS = 3000;
const TOTAL_BILLINGS = 6000;

const pools = [];
for (let i = 0; i < SHARD_COUNT; i += 1) {
  pools.push(new Pool({
    host: process.env[`DB_HOST_${i + 1}`] || `shard${i + 1}`,
    port: 5432,
    user: process.env.DB_USER || 'clinic',
    password: process.env.DB_PASSWORD || 'clinicpass',
    database: process.env.DB_NAME || 'clinicdb',
    connectionTimeoutMillis: 5000,
  }));
}

function shardIndexFor(id) {
  return ((Number(id) % SHARD_COUNT) + SHARD_COUNT) % SHARD_COUNT;
}

// Generator acak sederhana dengan seed tetap supaya data selalu sama.
let state = 20261217;
function rand() {
  state = (state * 1103515245 + 12345) % 2147483648;
  return state / 2147483648;
}
function pick(list) {
  return list[Math.floor(rand() * list.length)];
}

const firstNames = ['Andi', 'Budi', 'Citra', 'Dewi', 'Eko', 'Fitri', 'Galih', 'Hana', 'Ilham', 'Joko', 'Kartika', 'Lukman', 'Maya', 'Nanda', 'Putri', 'Rian', 'Sari', 'Teguh', 'Utami', 'Wahyu'];
const lastNames = ['Pratama', 'Saputra', 'Wulandari', 'Nugroho', 'Rahmawati', 'Hidayat', 'Firmansyah', 'Anggraini', 'Setiawan', 'Puspita'];
const cities = ['Sukabumi', 'Bogor', 'Bandung', 'Jakarta', 'Depok', 'Bekasi', 'Cianjur', 'Garut'];
const specialties = ['Umum', 'Anak', 'Gigi', 'Kandungan', 'Penyakit Dalam', 'Mata', 'Kulit', 'THT'];
const diagnoses = ['Flu biasa', 'Demam', 'Hipertensi', 'Diabetes tipe 2', 'Asma', 'Gastritis', 'Nyeri punggung', 'Alergi kulit'];
const medicineNames = ['Paracetamol 500mg', 'Amoxicillin 500mg', 'Ibuprofen 400mg', 'Cetirizine 10mg', 'Omeprazole 20mg', 'Metformin 500mg', 'Amlodipine 5mg', 'Salbutamol inhaler', 'Vitamin C 500mg', 'Antasida tablet'];

const clinics = [];
for (let id = 1; id <= 6; id += 1) {
  clinics.push([id, `Klinik Sehat ${id}`, cities[(id - 1) % cities.length], `Jl. Melati No. ${id * 7}`]);
}

const doctors = [];
for (let id = 1; id <= 30; id += 1) {
  doctors.push([id, ((id - 1) % 6) + 1, `dr. ${pick(firstNames)} ${pick(lastNames)}`, specialties[(id - 1) % specialties.length]]);
}

const medicines = [];
for (let id = 1; id <= 40; id += 1) {
  const base = medicineNames[(id - 1) % medicineNames.length];
  medicines.push([id, id > medicineNames.length ? `${base} varian ${Math.ceil(id / medicineNames.length)}` : base, 'tablet', 5000 + id * 1500]);
}

// Insert banyak baris sekaligus per potongan 500 baris.
async function insertRows(pool, table, columns, rows) {
  const chunkSize = 500;
  for (let start = 0; start < rows.length; start += chunkSize) {
    const chunk = rows.slice(start, start + chunkSize);
    const values = [];
    const placeholders = chunk.map((row, rowIndex) => {
      const marks = row.map((_, colIndex) => `$${rowIndex * columns.length + colIndex + 1}`);
      values.push(...row);
      return `(${marks.join(', ')})`;
    });
    await pool.query(
      `INSERT INTO ${table} (${columns.join(', ')}) VALUES ${placeholders.join(', ')}`,
      values,
    );
  }
}

async function main() {
  console.log(`Seed mulai untuk ${SHARD_COUNT} shard...`);

  // Data per shard disiapkan dulu di memori, lalu dimasukkan ke pemiliknya.
  const perShard = pools.map(() => ({
    patients: [], appointments: [], records: [], billings: [], stock: [],
  }));

  for (let id = 1; id <= TOTAL_PATIENTS; id += 1) {
    const year = 1960 + Math.floor(rand() * 55);
    const month = String(1 + Math.floor(rand() * 12)).padStart(2, '0');
    const day = String(1 + Math.floor(rand() * 28)).padStart(2, '0');
    perShard[shardIndexFor(id)].patients.push([
      id,
      `${pick(firstNames)} ${pick(lastNames)}`,
      rand() < 0.5 ? 'L' : 'P',
      `${year}-${month}-${day}`,
      `08${String(100000000 + id * 37).slice(0, 9)}`,
      pick(cities),
    ]);
  }

  for (let i = 1; i <= TOTAL_APPOINTMENTS; i += 1) {
    const patientId = ((i - 1) % TOTAL_PATIENTS) + 1;
    perShard[shardIndexFor(patientId)].appointments.push([
      patientId,
      ((i - 1) % 30) + 1,
      ((i - 1) % 6) + 1,
      ((i - 1) % 40) + 1,
      1 + (i % 3),
      'BOOKED',
    ]);
  }

  for (let i = 1; i <= TOTAL_RECORDS; i += 1) {
    const patientId = ((i - 1) % TOTAL_PATIENTS) + 1;
    perShard[shardIndexFor(patientId)].records.push([
      patientId,
      ((i - 1) % 30) + 1,
      pick(diagnoses),
      'Kontrol berkala, kondisi stabil.',
      `2026-${String(1 + (i % 12)).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')}`,
    ]);
  }

  for (let i = 1; i <= TOTAL_BILLINGS; i += 1) {
    const patientId = ((i - 1) % TOTAL_PATIENTS) + 1;
    perShard[shardIndexFor(patientId)].billings.push([
      patientId,
      75000 + (i % 20) * 10000,
      'PAID',
    ]);
  }

  // Stok obat hanya disimpan di shard pemilik medicine_id.
  for (const [medicineId] of medicines) {
    perShard[shardIndexFor(medicineId)].stock.push([medicineId, 500]);
  }

  for (let index = 0; index < pools.length; index += 1) {
    const pool = pools[index];
    const data = perShard[index];
    await pool.query(
      'TRUNCATE billings, medical_records, appointments, medicine_stock, patients, medicines, doctors, clinics RESTART IDENTITY CASCADE',
    );
    // Replikasi: data referensi yang sama masuk ke semua shard.
    await insertRows(pool, 'clinics', ['id', 'name', 'city', 'address'], clinics);
    await insertRows(pool, 'doctors', ['id', 'clinic_id', 'name', 'specialty'], doctors);
    await insertRows(pool, 'medicines', ['id', 'name', 'unit', 'price'], medicines);
    // Fragmentasi: hanya data milik shard ini.
    await insertRows(pool, 'medicine_stock', ['medicine_id', 'stock'], data.stock);
    await insertRows(pool, 'patients', ['id', 'name', 'gender', 'birth_date', 'phone', 'city'], data.patients);
    await insertRows(pool, 'appointments', ['patient_id', 'doctor_id', 'clinic_id', 'medicine_id', 'quantity', 'status'], data.appointments);
    await insertRows(pool, 'medical_records', ['patient_id', 'doctor_id', 'diagnosis', 'notes', 'visit_date'], data.records);
    await insertRows(pool, 'billings', ['patient_id', 'amount', 'status'], data.billings);
    console.log(
      `shard${index + 1}: ${data.patients.length} pasien, ${data.appointments.length} janji temu, `
      + `${data.records.length} rekam medis, ${data.billings.length} tagihan, ${data.stock.length} baris stok obat`,
    );
  }

  console.log(`Seed selesai. Total ${TOTAL_PATIENTS} pasien tersebar di ${SHARD_COUNT} shard.`);
  await Promise.all(pools.map((pool) => pool.end()));
}

main().catch((err) => {
  console.error('Seed gagal:', err.message);
  process.exit(1);
});
