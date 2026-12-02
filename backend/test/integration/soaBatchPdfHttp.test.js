import assert from 'node:assert/strict';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import express from 'express';
import jwt from 'jsonwebtoken';
import pool from '../../config/db.js';
import errorHandler from '../../middleware/errorHandler.js';
import billingPeriodRoutes from '../../routes/billingPeriodRoutes.js';
import { loadForwardedSoaBatch } from '../../services/soa.js';

// The PDF contains synthetic statements in an in-memory database.
test('Admin downloads one PDF for a forwarded batch of 142 statements', { timeout: 120000 }, async () => {
  const db = new PGlite();
  const query = (sql, params) => db.query(sql, params, { parsers: { 1082: value => value } });
  const original = { query: pool.query, connect: pool.connect, jwtSecret: process.env.JWT_SECRET };
  let server;
  try {
    await db.exec(await readFile(new URL('../../database/schema.sql', import.meta.url), 'utf8'));
    const migrations = new URL('../../database/migrations/', import.meta.url);
    for (const filename of (await readdir(migrations)).filter(name => /^\d{3}_.+\.sql$/.test(name) && !name.startsWith('045_')).sort()) {
      await db.exec(await readFile(new URL(filename, migrations), 'utf8'));
    }
    await db.exec(`
      INSERT INTO users(id,full_name,email,password_hash,role,is_active,approval_status,auth_version) VALUES
        (1,'Fixture Admin','admin@example.invalid','fixture','ADMIN',TRUE,'APPROVED',0),
        (2,'Fixture Resident','resident@example.invalid','fixture','RESIDENT',TRUE,'APPROVED',0),
        (3,'Fixture Associate','associate@example.invalid','fixture','COLLECTOR',TRUE,'APPROVED',0),
        (4,'Fixture Super Admin','super@example.invalid','fixture','SUPER_ADMIN',TRUE,'APPROVED',0);
      INSERT INTO units(id,unit_number,floor)
        SELECT n,n::text,'2' FROM generate_series(1,142) AS n;
      INSERT INTO billing_periods(id,period_start,period_end,due_date,water_rate_per_cubic_m,association_dues_rate_per_sqm,created_by,status,period_type) VALUES
        (1,'2026-06-05','2026-07-05','2026-07-19',23,134.07,3,'FORWARDED','LIVE_BILLING'),
        (2,'2026-07-05','2026-08-05','2026-08-19',23,134.07,3,'GENERATED','LIVE_BILLING'),
        (3,'2026-05-01','2026-05-31','2026-05-31',23,0,1,'CLOSED','HISTORICAL_ANALYTICS');
      INSERT INTO unit_bills(id,unit_id,billing_period_id,generated_by,unit_number_snapshot,payer_name_snapshot,
        period_start_snapshot,period_end_snapshot,statement_date,due_date_snapshot,published_at,previous_reading_snapshot,current_reading_snapshot)
        SELECT 143-n,n,1,3,n::text,'Fixture Resident '||n,'2026-06-05','2026-07-05','2026-07-06','2026-07-19',
          CASE WHEN n%2=0 THEN NOW() END,100,104 FROM generate_series(1,142) AS n;
      INSERT INTO unit_bills(id,unit_id,billing_period_id,generated_by,unit_number_snapshot,payer_name_snapshot,
        period_start_snapshot,period_end_snapshot,statement_date,due_date_snapshot)
        SELECT 141+id,1,id,3,'1','Outside batch',period_start,period_end,period_end,due_date
        FROM billing_periods WHERE id IN (2,3);
      INSERT INTO bill_charges(unit_bill_id,charge_type,quantity,rate_applied,description)
        SELECT id,'WATER',4,23,'Fixture water' FROM unit_bills WHERE billing_period_id=1
        UNION ALL SELECT id,'ASSOCIATION_DUES',12,134.07,'Association dues' FROM unit_bills WHERE billing_period_id=1;
    `);
    pool.query = query;
    pool.connect = async () => ({ query, release() {} });
    process.env.JWT_SECRET = 'fixture-batch-pdf-test';
    const app = express();
    app.use('/api/billing-periods', billingPeriodRoutes);
    app.use(errorHandler);
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const request = (actor, id = 1, route = 'soa-batch.pdf') => fetch(`http://127.0.0.1:${server.address().port}/api/billing-periods/${id}/${route}`, {
      headers: actor ? { Authorization: `Bearer ${jwt.sign({ id: actor, authVersion: 0 }, process.env.JWT_SECRET)}` } : {},
    });

    assert.equal((await request(null)).status, 401);
    for (const actor of [2, 3, 4]) assert.equal((await request(actor)).status, 403);
    for (const id of [2, 3, 999]) assert.equal((await request(1, id)).status, 404);
    assert.equal((await request(null, 1, 'soa-units')).status, 401);
    for (const actor of [2, 3, 4]) assert.equal((await request(actor, 1, 'soa-units')).status, 403);
    for (const id of [2, 3, 999]) assert.deepEqual(await (await request(1, id, 'soa-units')).json(), { units: [] });
    const unitResponse = await request(1, 1, 'soa-units');
    assert.equal(unitResponse.status, 200);
    assert.equal(unitResponse.headers.get('cache-control'), 'private, no-store');
    const { units } = await unitResponse.json();
    assert.deepEqual(units.map(unit => unit.unitNumber), Array.from({ length: 142 }, (_, i) => String(i + 1)));
    assert.deepEqual(Object.keys(units[0]).sort(), ['id', 'unitNumber']);
    assert.equal(Number(units[0].id), 142);

    const batch = await loadForwardedSoaBatch(pool, 1);
    assert.deepEqual(batch.bills.map(bill => bill.unitNumber), Array.from({ length: 142 }, (_, i) => String(i + 1)));
    assert.ok(batch.bills.every(bill => bill.charges.length === 2));
    assert.equal(batch.bills.filter(bill => bill.publishedAt).length, 71);

    const response = await request(1);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^application\/pdf\b/);
    assert.match(response.headers.get('content-disposition'), /^attachment;.*billing-batch-1\.pdf/);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    const pdf = Buffer.from(await response.arrayBuffer());
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    assert.equal((pdf.toString('latin1').match(/\/Type \/Page\b/g) || []).length, 142);
    if (process.env.SOA_BATCH_PDF_FIXTURE) await writeFile(process.env.SOA_BATCH_PDF_FIXTURE, pdf);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    pool.query = original.query;
    pool.connect = original.connect;
    if (original.jwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = original.jwtSecret;
    await db.close();
  }
});
