-- Skema ini dipasang di SETIAP shard.
-- Yang membedakan isi tiap shard adalah data hasil seed:
--   * data pasien hanya masuk ke shard pemilik patient_id
--   * data referensi (klinik/dokter/obat) masuk ke semua shard (replikasi)
--   * stok obat hanya masuk ke shard pemilik medicine_id

CREATE TABLE IF NOT EXISTS clinics (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  city        TEXT NOT NULL,
  address     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS doctors (
  id          INTEGER PRIMARY KEY,
  clinic_id   INTEGER NOT NULL REFERENCES clinics(id),
  name        TEXT NOT NULL,
  specialty   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS medicines (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  unit        TEXT NOT NULL,
  price       NUMERIC(12,2) NOT NULL
);

CREATE TABLE IF NOT EXISTS medicine_stock (
  medicine_id INTEGER PRIMARY KEY REFERENCES medicines(id),
  stock       INTEGER NOT NULL CHECK (stock >= 0)
);

CREATE TABLE IF NOT EXISTS patients (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  gender      TEXT NOT NULL,
  birth_date  DATE NOT NULL,
  phone       TEXT NOT NULL,
  city        TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS appointments (
  id            SERIAL PRIMARY KEY,
  patient_id    INTEGER NOT NULL REFERENCES patients(id),
  doctor_id     INTEGER NOT NULL REFERENCES doctors(id),
  clinic_id     INTEGER NOT NULL REFERENCES clinics(id),
  medicine_id   INTEGER REFERENCES medicines(id),
  quantity      INTEGER NOT NULL DEFAULT 1,
  status        TEXT NOT NULL DEFAULT 'PENDING',
  scheduled_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS medical_records (
  id            SERIAL PRIMARY KEY,
  patient_id    INTEGER NOT NULL REFERENCES patients(id),
  doctor_id     INTEGER NOT NULL REFERENCES doctors(id),
  diagnosis     TEXT NOT NULL,
  notes         TEXT NOT NULL,
  visit_date    DATE NOT NULL
);

CREATE TABLE IF NOT EXISTS billings (
  id            SERIAL PRIMARY KEY,
  patient_id    INTEGER NOT NULL REFERENCES patients(id),
  amount        NUMERIC(12,2) NOT NULL,
  status        TEXT NOT NULL DEFAULT 'PAID',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_appointments_patient ON appointments(patient_id);
CREATE INDEX IF NOT EXISTS idx_records_patient ON medical_records(patient_id);
CREATE INDEX IF NOT EXISTS idx_billings_patient ON billings(patient_id);
