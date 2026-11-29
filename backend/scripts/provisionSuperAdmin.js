import pool from '../config/db.js';
import { readSuperAdminSeed, seedSuperAdmin } from './superAdminSeed.js';

try {
  const account = readSuperAdminSeed({ required: true });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const message = await seedSuperAdmin(client, account);
    await client.query('COMMIT');
    console.log(message);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
} catch (error) {
  console.error(error.code ? 'Super Admin could not be provisioned. Check the database connection and role migration.' : error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
