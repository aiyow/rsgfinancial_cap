import { z } from 'zod';
import { hashPassword } from '../services/passwords.js';

const seedSchema = z.object({
  name: z.string().trim().min(1).max(205),
  email: z.string().trim().toLowerCase().email().max(255),
  password: z.string().min(1).max(256),
});

export function readSuperAdminSeed({ required = false } = {}) {
  const values = {
    name: process.env.SUPER_ADMIN_NAME,
    email: process.env.SUPER_ADMIN_EMAIL,
    password: process.env.SUPER_ADMIN_PASSWORD,
  };
  if (!required && !values.password) return null;

  const result = seedSchema.safeParse(values);
  if (!result.success) {
    throw new Error('Set SUPER_ADMIN_NAME, a valid SUPER_ADMIN_EMAIL, and a nonempty SUPER_ADMIN_PASSWORD up to 256 characters.');
  }
  return result.data;
}

export async function seedSuperAdmin(client, { name, email, password }) {
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['registration:' + email]);
  const { rows } = await client.query('SELECT role FROM users WHERE LOWER(BTRIM(email))=$1', [email]);
  if (rows.length === 1 && rows[0].role === 'SUPER_ADMIN') {
    return 'A Super Admin already uses this email.';
  }
  if (rows.length) {
    throw new Error('Choose a separate email address for the Super Admin account.');
  }

  const passwordHash = await hashPassword(password);
  await client.query(`INSERT INTO users (full_name,email,password_hash,role,approval_status,email_verified)
    VALUES ($1,$2,$3,'SUPER_ADMIN','APPROVED',TRUE)`, [name, email, passwordHash]);
  return 'Super Admin account created. Sign in and complete email verification.';
}
