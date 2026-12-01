import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import ExcelJS from 'exceljs';
import express from 'express';
import jwt from 'jsonwebtoken';
import pool from '../config/db.js';
import importRoutes from '../routes/analyticsImportRoutes.js';
import errorHandler from '../middleware/errorHandler.js';
import { createProtectedSoaExportService } from '../services/soa.js';
import { workbookMimeType } from '../services/spreadsheets.js';

async function workbookBytes(previous, current) {
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet('Readings').addRows([
    ['UNIT', 'PREVIOUS', 'PRESENT', 'CONSUMPTION', 'WRATE', 'WATER BILLED'],
    ['101', previous, current, current - previous, 23, (current - previous) * 23],
  ]);
  workbook.addWorksheet('Original notes').addRow(['Keep this sheet in the exact original download.']);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

test('SOA export quotas and original analytics workbooks survive their table merges', async t => {
  // Match the API's DATE and BYTEA representations in the disposable database.
  const db = new PGlite({ parsers: { 1082: value => value, 17: value => Buffer.from(value.slice(2), 'hex') } });
  const query = db.query.bind(db);
  const connect = async () => ({ query, release() {} });
  const database = { query, connect };
  const savedPool = { query: pool.query, connect: pool.connect };
  const savedSecret = process.env.JWT_SECRET;
  const environment = { JWT_SECRET: 'table-merge-fixture', SOA_PROTECTED_EXPORTS_ENABLED: 'true' };
  const directory = new URL('../database/migrations/', import.meta.url);
  const readMigration = filename => readFile(new URL(filename, directory), 'utf8');
  const rateMigration = await readMigration('050_merge_soa_export_rate_events.sql');
  const workbookMigration = await readMigration('051_merge_analytics_import_workbooks.sql');
  const originalWorkbook = await workbookBytes(100, 110);
  const ip = '192.0.2.20';
  const hash = value => createHmac('sha256', environment.JWT_SECRET).update(value).digest('hex');
  const tableCount = async () => (await query("SELECT count(*)::int AS count FROM pg_tables WHERE schemaname='public'")).rows[0].count;
  let server;

  try {
    await db.exec(await readFile(new URL('../database/schema.sql', import.meta.url), 'utf8'));
    for (const file of (await readdir(directory)).filter(name => /^\d{3}_.+\.sql$/.test(name) && name < '050').sort()) {
      await db.exec(await readMigration(file));
    }
    await db.exec(await readMigration('053_super_admin_role.sql'));

    await db.exec(`
      INSERT INTO users(id, full_name, email, password_hash, role, approval_status)
        VALUES (10,'Super Admin Fixture','super-admin@example.invalid','unused','SUPER_ADMIN','APPROVED');
      INSERT INTO units(id,unit_number,floor,billable_area_sqm,occupancy_status) VALUES(1,'101','1',30,'OCCUPIED');
      INSERT INTO billing_periods(id,period_start,period_end,due_date,water_rate_per_cubic_m,
        association_dues_rate_per_sqm,status,created_by,period_type,readings_visible_at,updated_at)
      VALUES(100,'2026-01-01','2026-01-31','2026-01-31',23,0,'CLOSED',10,'HISTORICAL_ANALYTICS',NOW(),'2026-01-15T00:00:00Z');
      SELECT setval(pg_get_serial_sequence('billing_periods','id'),100);
      INSERT INTO meter_readings(unit_id,billing_period_id,recorded_by,previous_reading,current_reading,validation_status)
        VALUES(1,100,10,100,110,'VALID');
    `);
    await query(`INSERT INTO analytics_import_workbooks(billing_period_id,original_name,workbook_data,uploaded_by,uploaded_at)
      VALUES(100,'January original.xlsx',$1,10,'2026-01-15T01:00:00Z')`, [originalWorkbook]);
    const seedLegacyEvents = (residentId, ipHash, count, age) => query(`
      WITH old_exports AS (
        INSERT INTO soa_exports(id,export_reference,resident_id,unit_bill_id,soa_revision,
          content_fingerprint,recipient_email,idempotency_key,status)
        SELECT gen_random_uuid(),'FX-'||left(gen_random_uuid()::text,24),$1,100,1,
          repeat('a',64),'resident@example.invalid',gen_random_uuid(),'FAILED'
        FROM generate_series(1,$3::int) RETURNING id,resident_id
      )
      INSERT INTO soa_export_rate_events(export_id,resident_id,ip_hash,created_at)
        SELECT id,resident_id,$2,NOW()-$4::interval FROM old_exports RETURNING *
    `, [residentId, ipHash, count, age]);
    const activeEvents = (await seedLegacyEvents(1, hash('192.0.2.10'), 5, '2 minutes')).rows;
    await seedLegacyEvents(2, hash(ip), 20, '2 minutes');
    const [expired] = (await seedLegacyEvents(3, hash('192.0.2.30'), 1, '61 minutes')).rows;
    const originalPeriod = (await query('SELECT updated_at FROM billing_periods WHERE id=100')).rows[0];
    const orphanId = randomUUID();
    await query('INSERT INTO soa_export_rate_events(export_id,resident_id,ip_hash) VALUES($1,1,$2)', [orphanId, hash(ip)]);

    await t.test('an unmatched active quota event prevents the old table from being removed', async () => {
      await assert.rejects(db.exec(rateMigration), /active SOA export rate event/);
      await db.exec('ROLLBACK');
      assert.equal(await tableCount(), 30);
      assert.equal((await query('SELECT export_id FROM soa_export_rate_events WHERE export_id=$1', [orphanId])).rows[0].export_id, orphanId);
      await query('DELETE FROM soa_export_rate_events WHERE export_id=$1', [orphanId]);
    });

    await t.test('both migrations verify the data and can be rerun', async () => {
      await db.exec(rateMigration);
      await db.exec(workbookMigration);
      assert.equal(await tableCount(), 28);

      for (const event of activeEvents) {
        const { rows: [migrated] } = await query('SELECT resident_id,rate_ip_hash,rate_event_at FROM soa_exports WHERE id=$1', [event.export_id]);
        assert.deepEqual(migrated, { resident_id: event.resident_id, rate_ip_hash: event.ip_hash, rate_event_at: event.created_at });
      }
      const expiredExport = (await query('SELECT rate_event_at,rate_ip_hash,status FROM soa_exports WHERE id=$1', [expired.export_id])).rows[0];
      assert.deepEqual(expiredExport, { rate_event_at: null, rate_ip_hash: null, status: 'FAILED' });
      const migratedWorkbook = (await query(`SELECT updated_at,import_workbook_name,import_workbook_data,
        import_workbook_uploaded_by,import_workbook_uploaded_at FROM billing_periods WHERE id=100`)).rows[0];
      assert.equal(migratedWorkbook.import_workbook_name, 'January original.xlsx');
      assert.deepEqual(migratedWorkbook.import_workbook_data, originalWorkbook);
      assert.equal(Number(migratedWorkbook.import_workbook_uploaded_by), 10);
      assert.equal(new Date(migratedWorkbook.import_workbook_uploaded_at).toISOString(), '2026-01-15T01:00:00.000Z');
      assert.deepEqual(migratedWorkbook.updated_at, originalPeriod.updated_at);

      await db.exec(rateMigration);
      await db.exec(workbookMigration);
      assert.equal(await tableCount(), 28);
    });

    await t.test('per-user and per-IP caps, idempotency and one-hour hash cleanup use the merged export table', async () => {
      const sent = [];
      const service = createProtectedSoaExportService({
        db: database, environment, checkDependencies: async () => {},
        source: async () => ({
          email: 'resident@example.invalid', residentName: 'Fixture Resident', fingerprint: 'a'.repeat(64),
          bill: { unitNumber: '101', soaRevision: 1, soaTemplate: { companyName: 'Fixture' } },
        }),
        logo: async () => null,
        render: async () => Buffer.from('plain fixture'),
        encrypt: async () => Buffer.from('encrypted fixture'),
        mailer: { async send(delivery) { sent.push(delivery.reference); } },
      });
      const rateLimited = error => error.status === 429 && error.code === 'EXPORT_RATE_LIMIT';
      await assert.rejects(service.create(200, 1, randomUUID(), '192.0.2.99'), rateLimited);
      await assert.rejects(service.create(200, 3, randomUUID(), ip), rateLimited);
      const key = randomUUID();
      const fresh = await service.create(200, 3, key, '192.0.2.99');
      assert.equal(fresh.status, 'READY');
      assert.equal((await service.create(200, 3, key, '192.0.2.99')).exportId, fresh.exportId);
      await assert.rejects(service.create(201, 3, randomUUID(), '192.0.2.99'), rateLimited);
      assert.equal(sent.length, 1);
      assert.ok(!JSON.stringify(fresh).includes(hash('192.0.2.99')));

      await query("UPDATE soa_exports SET rate_event_at=NOW()-INTERVAL '61 minutes' WHERE id=$1", [fresh.exportId]);
      await service.cleanup();
      assert.deepEqual((await query('SELECT status,rate_ip_hash,rate_event_at FROM soa_exports WHERE id=$1', [fresh.exportId])).rows[0],
        { status: 'READY', rate_ip_hash: null, rate_event_at: null });
    });

    process.env.JWT_SECRET = environment.JWT_SECRET;
    pool.query = query;
    pool.connect = connect;
    const app = express();
    app.use(express.json());
    app.use('/imports', importRoutes);
    app.use(errorHandler);
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const token = jwt.sign({ id: 10, authVersion: 0 }, environment.JWT_SECRET);
    function request(path, options) {
      return fetch(`http://127.0.0.1:${server.address().port}/imports${path}`, {
        ...options, headers: { Authorization: `Bearer ${token}`, ...options?.headers },
      });
    }
    async function checkDownload(month, expectedBytes) {
      const download = await request(`/${month}/workbook`);
      assert.equal(download.status, 200);
      assert.match(download.headers.get('cache-control'), /private, no-store/);
      assert.deepEqual(Buffer.from(await download.arrayBuffer()), expectedBytes);
    }

    await t.test('analytics upload, download, JSON replacement and deletion use the billing period row', async () => {
      const imports = await (await request('')).json();
      assert.equal(imports.imports[0].originalFilename, 'January original.xlsx');
      assert.equal(imports.imports[0].workbookData, undefined);
      await checkDownload('2026-01', originalWorkbook);

      const replacement = await workbookBytes(100, 111);
      const form = new FormData();
      form.append('periodMonth', '2026-01');
      form.append('file', new Blob([replacement], { type: workbookMimeType }), 'January replacement.xlsx');
      const uploaded = await request('', { method: 'POST', body: form });
      assert.equal(uploaded.status, 201, await uploaded.text());
      await checkDownload('2026-01', replacement);

      const json = await request('', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ periodMonth: '2026-01', waterRatePerCubicM: 23,
          readings: [{ unitId: 1, previousReading: 100, currentReading: 112 }] }),
      });
      assert.equal(json.status, 201, await json.text());
      const fallback = await request('/2026-01/workbook');
      assert.equal(fallback.status, 200);
      const rebuilt = new ExcelJS.Workbook();
      await rebuilt.xlsx.load(await fallback.arrayBuffer());
      assert.equal(rebuilt.worksheets[0].getCell('C2').value, 112);
      assert.equal(rebuilt.getWorksheet('Original notes'), undefined);
      const archive = (await query('SELECT import_workbook_data FROM billing_periods WHERE id=100')).rows[0];
      assert.equal(archive.import_workbook_data, null);
      assert.equal((await request('/2026-01', { method: 'DELETE' })).status, 200);
      assert.equal((await request('/2026-01/workbook')).status, 404);
    });
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    pool.query = savedPool.query;
    pool.connect = savedPool.connect;
    if (savedSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = savedSecret;
    await db.close();
  }
});
