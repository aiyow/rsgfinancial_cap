import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import express from 'express';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import nodemailer from 'nodemailer';
import pool from '../config/db.js';
import errorHandler from '../middleware/errorHandler.js';
import auth from '../routes/authRoutes.js';
import registrations from '../routes/residentRegistrationRoutes.js';
import units from '../routes/unitRoutes.js';
import assignments from '../routes/unitAssignmentRoutes.js';
import users from '../routes/userRoutes.js';
import dashboard from '../routes/dashboardRoutes.js';
import audit from '../routes/auditLogRoutes.js';
import notifications from '../routes/notificationRoutes.js';
import analytics from '../routes/analyticsRoutes.js';
import reports from '../routes/financialReportRoutes.js';
import bills from '../routes/billRoutes.js';
import payments from '../routes/paymentRoutes.js';
import recommendations from '../routes/prescriptiveRecommendationRoutes.js';
import { createSoaExportRouter } from '../routes/soaExportRoutes.js';
import { createProtectedSoaExportService } from '../services/soa.js';

test('registration review and Super Admin capabilities work against the migrated schema', async () => {
  const database = new PGlite({ parsers: { 1082: value => value } });
  const query = database.query.bind(database);
  const original = { query: pool.query, connect: pool.connect, transport: nodemailer.createTransport };
  const environment = {
    JWT_SECRET: 'super-admin-fixture',
    SMTP_HOST: 'smtp.example.invalid',
    SMTP_USER: 'fixture',
    SMTP_PASSWORD: 'fixture',
    SMTP_FROM: 'fixture@example.invalid',
    LOGIN_OTP_RECOVERY_ADMIN_EMAIL: 'super@example.invalid',
  };
  const previous = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]));
  const migrations = new URL('../database/migrations/', import.meta.url);
  const mail = [];
  let server;
  try {
    await database.exec(await readFile(new URL('../database/schema.sql', import.meta.url), 'utf8'));
    const files = (await readdir(migrations)).filter(name => /^\d{3}_.*\.sql$/.test(name)).sort();
    for (const name of files.filter(name => name < '052')) {
      await database.exec(await readFile(new URL(name, migrations), 'utf8'));
    }
    const password = 'FixturePassword7!';
    const passwordHash = await bcrypt.hash(password, 4);
    await query(`INSERT INTO users(id,full_name,email,password_hash,email_verified,role,approval_status) VALUES
      (1,'Regular Admin','admin@example.invalid',$1,TRUE,'ADMIN','APPROVED'),
      (2,'Billing Associate','billing@example.invalid',$1,TRUE,'COLLECTOR','APPROVED'),
      (3,'Resident','resident@example.invalid',$1,TRUE,'RESIDENT','PENDING'),
      (4,'Legacy Resident','legacy@example.invalid',$1,FALSE,'RESIDENT','PENDING')`, [passwordHash]);
    for (const name of files.filter(name => name >= '052')) {
      await database.exec(await readFile(new URL(name, migrations), 'utf8'));
    }
    await query(`INSERT INTO users(id,full_name,email,password_hash,email_verified,role) VALUES
      (5,'Super Admin','super@example.invalid',$1,TRUE,'SUPER_ADMIN')`, [passwordHash]);
    await database.exec(`SELECT setval(pg_get_serial_sequence('users','id'), 5);
      INSERT INTO units(id,unit_number,floor) VALUES (10,'305','3'),(11,'402','4');
      INSERT INTO billing_periods(id,period_start,period_end,due_date,water_rate_per_cubic_m,
        association_dues_rate_per_sqm,created_by,status,period_type) VALUES
        (20,'2020-03-01','2020-04-01','2020-04-10',23,100,2,'FORWARDED','LIVE_BILLING'),
        (21,'2020-04-01','2020-05-01','2020-05-10',23,100,2,'FORWARDED','LIVE_BILLING');
      INSERT INTO unit_bills(id,unit_id,billing_period_id,generated_by,unit_number_snapshot,payer_name_snapshot,
        payer_email_snapshot,period_start_snapshot,period_end_snapshot,statement_date,due_date_snapshot,
        previous_reading_snapshot,current_reading_snapshot,published_at) VALUES
        (30,11,20,2,'402','Previous Resident','previous@example.invalid','2020-03-01','2020-04-01','2020-04-02','2020-04-10',10,13,NOW()),
        (31,11,21,2,'402','Previous Resident','previous@example.invalid','2020-04-01','2020-05-01','2020-05-02','2020-05-10',13,17,NOW());
      INSERT INTO bill_charges(unit_bill_id,charge_type,quantity,rate_applied,description) VALUES
        (30,'WATER',3,23,'Water consumption'),(31,'WATER',4,23,'Water consumption'),
        (31,'ASSOCIATION_DUES',1,100,'Association dues');
      INSERT INTO payment_submissions(id,unit_id,target_unit_bill_id,submitted_by,receipt_path,
        receipt_original_name,receipt_mime_type,receipt_sha256,ocr_quality_status,payment_purpose)
      VALUES (40,11,31,4,'unavailable.png','unavailable.png','image/png',REPEAT('1',64),'GOOD','WATER');`);
    Object.assign(process.env, environment);
    nodemailer.createTransport = () => ({ async sendMail(message) { mail.push(message); } });
    pool.query = query;
    pool.connect = async () => ({ query, release() {} });

    const app = express();
    app.use(express.json());
    app.use('/api', createSoaExportRouter(createProtectedSoaExportService({
      db: pool, environment: { SOA_PROTECTED_EXPORTS_ENABLED: 'true' }, checkDependencies: async () => {},
    })));
    for (const [path, route] of Object.entries({ auth, 'registration-requests': registrations, units,
      'unit-assignments': assignments, users, dashboard, 'audit-logs': audit, notifications, analytics, reports,
      bills, payments, 'prescriptive-recommendations': recommendations })) {
      app.use('/api/' + path, route);
    }
    app.use(errorHandler);
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const token = id => jwt.sign({ id, authVersion: id === 3 ? 1 : 0 }, environment.JWT_SECRET);
    async function request(path, id, method = 'GET', data) {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api/${path}`, {
        method, headers: {
          ...(id ? { authorization: 'Bearer ' + token(id) } : {}),
          ...(data ? { 'content-type': 'application/json' } : {}),
        },
        body: data ? JSON.stringify(data) : undefined,
      });
      const type = response.headers.get('content-type');
      return { status: response.status, body: type?.includes('json') ? await response.json() : await response.arrayBuffer() };
    }

    const login = await request('auth/login', null, 'POST', { email: 'super@example.invalid', password });
    assert.equal(login.status, 202);
    const otp = mail.at(-1).text.match(/\b\d{6}\b/)[0];
    const loggedIn = await request('auth/login/verify', null, 'POST', { challengeId: login.body.challengeId, otp });
    assert.equal(loggedIn.status, 200);
    assert.equal(loggedIn.body.user.role, 'SUPER_ADMIN');

    for (const path of ['users', 'audit-logs']) {
      assert.equal((await request(path, 1)).status, 403);
      assert.equal((await request(path, 5)).status, 200);
    }
    assert.equal((await request('units/10', 1, 'PATCH', { floor: '4' })).status, 403);
    assert.equal((await request('units/10', 5, 'PATCH', { floor: '4' })).status, 200);
    assert.equal((await request('unit-assignments', 1, 'POST', {})).status, 403);
    assert.equal((await request('registration-requests', 5)).status, 403);
    const pending = (await request('registration-requests', 1)).body.requests;
    assert.equal(pending.length, 2);
    const application = pending.find(row => Number(row.userId) === 3);
    const legacy = pending.find(row => Number(row.userId) === 4);
    const choice = { unitId: 11, relationshipType: 'TENANT', effectiveDate: '2020-02-15' };
    assert.equal((await request(`registration-requests/${legacy.id}/approve`, 1, 'POST', choice)).status, 409);
    assert.equal((await request(`registration-requests/${application.id}/approve`, 1, 'POST', choice)).status, 200);
    assert.equal((await request(`registration-requests/${application.id}/approve`, 1, 'POST', choice)).status, 409);
    const tenantBills = await request('bills', 3);
    assert.equal(tenantBills.status, 200, JSON.stringify(tenantBills.body));
    assert.deepEqual(tenantBills.body.bills.map(bill => Number(bill.id)), [31]);
    const eligibleBill = (await request('bills/31', 3)).body.bill;
    assert.equal(eligibleBill.payerName, 'Resident');
    assert.deepEqual(eligibleBill.charges.map(charge => charge.chargeType), ['WATER']);
    assert.equal((await request('bills/30', 3)).status, 404);
    assert.equal((await request('bills/30/protected-exports', 3)).status, 404);
    assert.equal((await request('payments/40/receipt', 3)).status, 404);
    assert.deepEqual((await request('payments', 3)).body.payments, []);
    assert.equal((await request(`registration-requests/${legacy.id}/reject`, 1, 'POST', { reason: 'No occupancy record' })).status, 200);
    const sent = await request('auth/register/send-otp', null, 'POST', { email: legacy.email });
    assert.equal(sent.status, 200);
    const verified = await request('auth/register/verify-otp', null, 'POST', {
      email: legacy.email, challengeId: sent.body.challengeId, otp: mail.at(-1).text.match(/\b\d{6}\b/)[0],
    });
    assert.equal(verified.status, 200);
    assert.deepEqual(verified.body.units.map(unit => Object.keys(unit).sort()), [['id', 'unitNumber'], ['id', 'unitNumber']]);
    const reapplied = await request('auth/register', null, 'POST', {
      email: legacy.email, fullName: 'Legacy Resident', password, registrationToken: verified.body.registrationToken, requestedUnitId: 10,
    });
    assert.equal(reapplied.status, 201, JSON.stringify(reapplied.body));
    assert.equal(Number(reapplied.body.user.id), Number(legacy.userId));
    assert.notEqual((await request('registration-requests', 1)).body.requests[0].id, legacy.id);

    const inbox = (await request('notifications', 5)).body.notifications;
    assert.equal(inbox.length, 2);
    const entry = new URL(inbox.find(item => item.title.includes('rejected')).href, 'https://example.invalid').searchParams.get('entry');
    const log = (await request(`audit-logs?entry=${entry}`, 5)).body.logs[0];
    assert.equal(log.remarks, 'No occupancy record');
    assert.equal(log.actorRole, 'ADMIN');
    assert.equal((await request(`notifications/${inbox[0].id}/read`, 1, 'PATCH')).status, 404);

    const assigned = (await request('unit-assignments', 5)).body.assignments[0];
    assert.equal(Number(assigned.unitId), 11);
    assert.equal((await request(`unit-assignments/${assigned.id}`, 1, 'DELETE')).status, 403);
    assert.equal((await request(`unit-assignments/${assigned.id}`, 5, 'DELETE')).status, 200);
    assert.equal((await request('bills/31', 3)).status, 404);
    assert.equal((await request('dashboard/overview', 5)).status, 200);
    assert.equal((await request('analytics/overview', 5)).status, 200);
    const refreshed = await request('analytics/refresh-forecasts', 5, 'POST');
    assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
    assert.equal((await request('prescriptive-recommendations/999', 5, 'DELETE')).status, 404);
    assert.equal((await request('reports/financial', 5)).status, 200);
    assert.equal((await request('reports/financial/export?tab=dues', 5)).status, 200);
    assert.equal((await request('units/soa-names', 5, 'PATCH', { names: [{ unitId: 10, soaResidentName: 'Billing name' }] })).status, 200);
    assert.equal((await request('reports/financial', 2)).status, 200);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    pool.query = original.query;
    pool.connect = original.connect;
    nodemailer.createTransport = original.transport;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await database.close();
  }
});
