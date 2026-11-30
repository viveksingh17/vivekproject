import { ensureDatabaseInitialized, pool } from '../src/db.js';

try {
  await ensureDatabaseInitialized();
  console.log('Database initialization completed.');
} finally {
  await pool.end();
}
