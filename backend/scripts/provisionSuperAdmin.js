import { z } from 'zod';
import pool from '../config/db.js';
import { hashPassword, newPasswordSchema } from '../services/passwords.js';

const schema = z.object({
  name: z.string().trim().min(1).max(205),
  email: z.string().trim().toLowerCase().email().max(255),
  password: newPasswordSchema,
});

try {
  const result = schema.safeParse({
    name: process.env.SUPER_ADMIN_NAME,
    email: process.env.SUPER_ADMIN_EMAIL,
    password: process.env.SUPER_ADMIN_PASSWORD,
  });
  if (!result.success) {
    throw new Error('Set SUPER_ADMIN_NAME, SUPER_ADMIN_EMAIL and a password that meets the account password policy.');
  }
  const { name, email, password } = result.data;
  const passwordHash = await hashPassword(password);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ['registration:' + email]);
    const existing = await client.query('SELECT role FROM users WHERE LOWER(BTRIM(email))=$1', [email]);
    if (existing.rows.length === 1 && existing.rows[0].role === 'SUPER_ADMIN') {
      await client.query('ROLLBACK');
      console.log('A Super Admin already uses this email. The account was left in place.');
    } else if (existing.rows.length) {
      throw new Error('Choose a separate email address for the Super Admin account.');
    } else {
      await client.query(`INSERT INTO users (full_name,email,password_hash,role,approval_status,email_verified)
        VALUES ($1,$2,$3,'SUPER_ADMIN','APPROVED',TRUE)`, [name, email, passwordHash]);
      await client.query('COMMIT');
      console.log('Super Admin account created. Sign in and complete email verification.');
    }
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
