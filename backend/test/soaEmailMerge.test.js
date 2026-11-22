import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import express from 'express';
import jwt from 'jsonwebtoken';
import nodemailer from 'nodemailer';
import pool from '../config/db.js';
import billRoutes from '../routes/billRoutes.js';
import billingPeriodRoutes from '../routes/billingPeriodRoutes.js';
import errorHandler from '../middleware/errorHandler.js';
import { runSoaReminderJob } from '../services/email.js';

test('SOA email merge preserves history and isolates publication and reminder workflows', async t => {
  // Match the API's DATE parser so the scheduler receives YYYY-MM-DD values.
  const db = new PGlite({ parsers: { 1082: value => value } });
  const query = db.query.bind(db);
  const original = { query: pool.query, connect: pool.connect, transport: nodemailer.createTransport };
  const fixtureEnv = {
    JWT_SECRET: 'soa-email-merge-fixture',
    SMTP_HOST: 'smtp.example.invalid', SMTP_USER: 'fixture', SMTP_PASSWORD: 'fixture', SMTP_FROM: 'fixture@example.invalid',
  };
  const previousEnv = Object.fromEntries(Object.keys(fixtureEnv).map(key => [key, process.env[key]]));
  const migrations = new URL('../database/migrations/', import.meta.url);
  const readMigration = name => readFile(new URL(name, migrations), 'utf8');
  const mergeSql = await readMigration('049_merge_soa_email_deliveries.sql');
  const deliveries = () => query('SELECT * FROM soa_email_deliveries ORDER BY id').then(result => result.rows);
  const tableCount = async () => (await query("SELECT COUNT(*)::int AS count FROM pg_tables WHERE schemaname = 'public'")).rows[0].count;
  const emails = [];
  let server;

  try {
    await db.exec(await readFile(new URL('../database/schema.sql', import.meta.url), 'utf8'));
    for (const file of (await readdir(migrations)).filter(name => /^\d{3}_.+\.sql$/.test(name) && name < '049').sort()) {
      await db.exec(await readMigration(file));
    }
    await db.exec(`
      INSERT INTO users(id,full_name,email,password_hash,role,approval_status) VALUES
        (1,'Fixture Admin','admin@example.invalid','fixture','ADMIN','APPROVED'),
        (2,'Fixture Resident','resident@example.invalid','fixture','RESIDENT','APPROVED');
      INSERT INTO units(id,unit_number,floor,billable_area_sqm,occupancy_status) VALUES(10,'231','2',30,'OCCUPIED');
      INSERT INTO unit_assignments(unit_id,user_id,relationship_type,start_date,is_primary_payer)
        VALUES(10,2,'OWNER','2020-01-01',TRUE);
      INSERT INTO billing_periods(id,period_start,period_end,due_date,water_rate_per_cubic_m,association_dues_rate_per_sqm,created_by,status)
        VALUES(1,'2026-11-01','2026-11-30','2026-12-10',10,10,1,'FORWARDED');
      INSERT INTO unit_bills(id,unit_id,billing_period_id,generated_by,unit_number_snapshot,payer_name_snapshot,
        period_start_snapshot,period_end_snapshot,statement_date,due_date_snapshot,published_at,published_by)
        VALUES(100,10,1,1,'231','Fixture Resident','2026-11-01','2026-11-30','2026-12-01','2026-12-10','2026-12-01T01:00:00Z',1);
      INSERT INTO bill_charges(unit_bill_id,charge_type,quantity,rate_applied) VALUES(100,'WATER',5,10);
      INSERT INTO soa_email_deliveries(id,unit_bill_id,recipient_user_id,recipient_name,recipient_email,status,attempt_count,last_error)
        VALUES(900,100,2,'Fixture Resident','resident@example.invalid','FAILED',1,'Publication failed');
      INSERT INTO soa_reminder_deliveries(id,unit_bill_id,recipient_user_id,recipient_name,recipient_email,
        due_date,reminder_type,status,attempt_count,last_error,last_attempted_at,sent_at,created_at,updated_at)
        VALUES
        (900,100,2,'Fixture Resident','resident@example.invalid','2026-12-10','DUE_SOON','SENT',1,NULL,
          '2026-12-07T01:00:00Z','2026-12-07T01:00:05Z','2026-12-07T01:00:00Z','2026-12-07T01:00:05Z'),
        (901,100,2,'Fixture Resident','resident@example.invalid','2026-12-10','DUE_TODAY','FAILED',2,'Reminder failed',
          '2026-12-10T01:01:00Z',NULL,'2026-12-10T01:00:00Z','2026-12-10T01:01:00Z');
    `);

    const legacyPublication = (await deliveries())[0];
    const legacyReminders = (await query('SELECT * FROM soa_reminder_deliveries ORDER BY id')).rows;
    assert.equal(await tableCount(), 31);
    await db.exec(mergeSql);
    assert.equal(await tableCount(), 30);

    await t.test('existing ID collisions are resolved and all delivery fields survive the upgrade', async () => {
      const [publication, ...reminders] = await deliveries();
      const { email_type, due_date, legacy_reminder_id, ...publicationFields } = publication;
      assert.deepEqual([email_type, due_date, legacy_reminder_id], ['PUBLICATION', null, null]);
      assert.deepEqual(publicationFields, legacyPublication);

      assert.equal(reminders.length, legacyReminders.length);
      for (const { id, legacy_reminder_id, email_type, ...fields } of reminders) {
        assert.ok(Number(id) > 901);
        const old = legacyReminders.find(row => row.id === legacy_reminder_id);
        assert.ok(old);
        const { reminder_type, ...oldFields } = old;
        assert.equal(email_type, reminder_type);
        assert.deepEqual({ ...fields, id: legacy_reminder_id }, oldFields);
      }

      await db.exec(mergeSql);
      assert.deepEqual(await deliveries(), [publication, ...reminders]);
      const duplicate = await query(`INSERT INTO soa_email_deliveries(unit_bill_id,recipient_email)
        VALUES(100,'resident@example.invalid')
        ON CONFLICT (unit_bill_id,recipient_email) WHERE email_type='PUBLICATION' DO NOTHING RETURNING id`);
      assert.equal(duplicate.rows.length, 0);
    });

    Object.assign(process.env, fixtureEnv);
    nodemailer.createTransport = () => ({ async sendMail(message) { emails.push(message); } });
    pool.query = query;
    pool.connect = async () => ({ query, release() {} });
    const app = express();
    app.use(express.json());
    app.use('/billing-periods', billingPeriodRoutes);
    app.use('/bills', billRoutes);
    app.use(errorHandler);
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const token = jwt.sign({ id: 1, authVersion: 0 }, process.env.JWT_SECRET);
    async function request(path, method = 'GET') {
      const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
        method, headers: { Authorization: `Bearer ${token}` },
      });
      return { status: response.status, body: await response.json() };
    }

    await t.test('SOA summaries, Admin retry and Admin resend only process publication emails', async () => {
      const failed = await request('/bills/100');
      assert.equal(failed.status, 200, JSON.stringify(failed.body));
      assert.deepEqual(failed.body.bill.emailDelivery, { pending: 0, sent: 0, failed: 1 });
      const before = (await deliveries()).slice(1);

      for (const operation of ['retry', 'resend']) {
        const result = await request(`/billing-periods/1/bills/100/email-deliveries/${operation}`, 'POST');
        assert.equal(result.status, 200, JSON.stringify(result.body));
        assert.deepEqual(result.body.emailSummary, { sent: 1, failed: 0, skipped: 0 });
      }

      assert.equal(emails.length, 2);
      const [publication, ...reminders] = await deliveries();
      assert.equal(publication.status, 'SENT');
      assert.equal(publication.attempt_count, 3);
      assert.deepEqual(reminders, before);
    });

    await t.test('scheduled reminders still deduplicate and retry without affecting publication', async () => {
      const reminderTypes = [];
      const run = time => runSoaReminderJob({
        database: { query },
        now: new Date(time),
        applyLatePenalties: async () => {},
        sendReminder: async (delivery, type) => { reminderTypes.push(type); },
        logger: { log() {}, error() {} },
      });

      const [publication] = await deliveries();
      assert.equal((await run('2026-12-10T01:05:00Z')).sent, 1);
      assert.equal((await run('2026-12-10T01:06:00Z')).skipped, 1);
      assert.equal((await run('2026-12-11T01:00:00Z')).sent, 1);
      assert.equal((await run('2026-12-12T01:00:00Z')).skipped, 1);
      assert.deepEqual(reminderTypes, ['DUE_TODAY', 'OVERDUE']);

      const [after, ...reminders] = await deliveries();
      assert.deepEqual(after, publication);
      assert.equal(reminders.find(row => row.email_type === 'DUE_TODAY').attempt_count, 3);
      assert.ok(reminders.every(row => row.status === 'SENT'));
    });

    await t.test('unpublishing cancels the publication email and retains reminder history', async () => {
      const before = (await deliveries()).slice(1);
      const result = await request('/billing-periods/1/bills/100/unpublish', 'POST');
      assert.equal(result.status, 200, JSON.stringify(result.body));
      assert.equal(result.body.cancelledEmailDeliveries, 1);
      assert.deepEqual(await deliveries(), before);
    });
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    pool.query = original.query;
    pool.connect = original.connect;
    nodemailer.createTransport = original.transport;
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await db.close();
  }
});
