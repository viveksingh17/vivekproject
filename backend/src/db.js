import pg from 'pg';
import bcrypt from 'bcryptjs';
import { config } from './config.js';

const { Pool } = pg;
export const pool = new Pool({
  connectionString: config.databaseUrl,
  max: config.databasePoolMax,
  idleTimeoutMillis: 10_000,
  connectionTimeoutMillis: 10_000,
  ssl: config.databaseSsl ? { rejectUnauthorized: false } : undefined
});

export async function initializeDatabase() {
  if (!config.databaseUrl) throw new Error('DATABASE_URL is required.');
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [741_2026]);
    await client.query('BEGIN');
    await client.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      email VARCHAR(255) UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      full_name VARCHAR(255) NOT NULL,
      phone VARCHAR(40),
      phone_verified BOOLEAN NOT NULL DEFAULT FALSE,
      phone_verified_at TIMESTAMPTZ,
      city VARCHAR(120),
      state VARCHAR(120),
      role VARCHAR(20) NOT NULL DEFAULT 'user',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS password_resets (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      used_at TIMESTAMPTZ
    );
    CREATE TABLE IF NOT EXISTS payments (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
      currency VARCHAR(3) NOT NULL DEFAULT 'INR',
      provider VARCHAR(30) NOT NULL DEFAULT 'mock',
      provider_order_id VARCHAR(255),
      provider_payment_id VARCHAR(255),
      guest_full_name VARCHAR(255),
      guest_phone VARCHAR(40),
      verification_id VARCHAR(255),
      status VARCHAR(20) NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'paid', 'failed', 'refunded')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS payments_user_id_idx ON payments(user_id);
    ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_verified BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_verified_at TIMESTAMPTZ;
    ALTER TABLE payments ADD COLUMN IF NOT EXISTS guest_full_name VARCHAR(255);
    ALTER TABLE payments ADD COLUMN IF NOT EXISTS guest_phone VARCHAR(40);
    ALTER TABLE payments ADD COLUMN IF NOT EXISTS verification_id VARCHAR(255);
    ALTER TABLE payments ALTER COLUMN user_id DROP NOT NULL;
    CREATE TABLE IF NOT EXISTS phone_otps (
      id BIGSERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      full_name VARCHAR(255) NOT NULL,
      phone VARCHAR(40) NOT NULL,
      otp_hash TEXT NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      verified_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      request_ip INET
    );
    CREATE INDEX IF NOT EXISTS phone_otps_phone_created_at_idx ON phone_otps(phone, created_at DESC);
    CREATE TABLE IF NOT EXISTS audit_logs (
      id BIGSERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      event VARCHAR(80) NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'success',
      ip_address INET,
      user_agent TEXT,
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS audit_logs_user_id_idx ON audit_logs(user_id);
    CREATE INDEX IF NOT EXISTS audit_logs_event_idx ON audit_logs(event);
    CREATE INDEX IF NOT EXISTS audit_logs_created_at_idx ON audit_logs(created_at DESC);
    `);

    const existing = await client.query('SELECT id FROM users WHERE email = $1', [config.adminEmail.toLowerCase()]);
    if (!existing.rowCount) {
      const hash = await bcrypt.hash(config.adminPassword, 12);
      await client.query(
        'INSERT INTO users (email, password_hash, full_name, role) VALUES ($1, $2, $3, $4)',
        [config.adminEmail.toLowerCase(), hash, 'DevKripa Administrator', 'admin']
      );
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [741_2026]).catch(() => {});
    client.release();
  }
}

let initializationPromise;
export function ensureDatabaseInitialized() {
  initializationPromise ||= initializeDatabase().catch((error) => {
    initializationPromise = undefined;
    throw error;
  });
  return initializationPromise;
}

export async function logAudit({ req, userId = null, event, status = 'success', metadata = {} }) {
  try {
    await pool.query(
      'INSERT INTO audit_logs (user_id, event, status, ip_address, user_agent, metadata) VALUES ($1,$2,$3,$4,$5,$6)',
      [userId, event, status, req?.ip || null, req?.get('user-agent') || null, metadata]
    );
  } catch (error) {
    console.error('Audit log write failed:', error.message);
  }
}
