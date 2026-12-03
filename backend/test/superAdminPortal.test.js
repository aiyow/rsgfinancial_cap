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
import residentRecords from '../routes/residentRecordsRoutes.js';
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
import { mockProofScanner, privacyAcknowledgment, syntheticProof, withProof } from './fixtures/registrationProof.js';
import { processRegistrationProof } from '../services/registrationProofQueue.js';
import { registrationProofOcr } from '../services/registrationProofOcr.js';

test('registration review and Super Admin capabilities work against the migrated schema', async t => {
  const database = new PGlite({ parsers: { 1082: value => value } });
  const query = database.query.bind(database);
  const scanner = await mockProofScanner();
  const original = { query: pool.query, connect: pool.connect, transport: nodemailer.createTransport };
  const environment = {
    ...scanner.configure,
    JWT_SECRET: 'super-admin-fixture',
    SMTP_HOST: 'smtp.example.invalid',
    SMTP_USER: 'fixture',
    SMTP_PASSWORD: 'fixture',
    SMTP_FROM: 'fixture@example.invalid',
    LOGIN_OTP_RECOVERY_ADMIN_EMAIL: 'super@example.invalid',
    SUPER_ADMIN_EMAIL: 'super@example.invalid',
    SUPER_ADMIN_LOCAL_PASSWORD_ONLY: 'false',
    STAFF_LOCAL_PASSWORD_ONLY: 'false',
    REGISTRATION_PROOF_OCR_ENABLED: 'false',
    NODE_ENV: 'test',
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
    nodemailer.createTransport = () => ({ async sendMail(message) { mail.push(message); return { accepted: [message.to] }; } });
    pool.query = query;
    pool.connect = async () => ({ query, release() {} });

    const app = express();
    app.use(express.json());
    app.use('/api', createSoaExportRouter(createProtectedSoaExportService({
      db: pool, environment: { SOA_PROTECTED_EXPORTS_ENABLED: 'true' }, checkDependencies: async () => {},
    })));
    for (const [path, route] of Object.entries({ auth, 'registration-requests': registrations, units,
      'unit-assignments': assignments, users, dashboard, 'audit-logs': audit, notifications, analytics, reports,
      bills, payments, 'prescriptive-recommendations': recommendations, 'admin/resident-records': residentRecords })) {
      app.use('/api/' + path, route);
    }
    app.use(errorHandler);
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const token = id => jwt.sign({ id, authVersion: id === 3 ? 1 : 0 }, environment.JWT_SECRET);
    async function request(path, id, method = 'GET', data, headers = {}) {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api/${path}`, {
        method, headers: {
          ...(id ? { authorization: 'Bearer ' + token(id) } : {}),
          ...(data && !(data instanceof FormData) ? { 'content-type': 'application/json' } : {}),
          ...headers,
        },
        body: data instanceof FormData ? data : data ? JSON.stringify(data) : undefined,
      });
      const type = response.headers.get('content-type');
      return { status: response.status, headers: response.headers, body: type?.includes('json') ? await response.json() : await response.arrayBuffer() };
    }

    const credentials = { email: 'super@example.invalid', password };
    const login = await request('auth/login', null, 'POST', credentials);
    assert.equal(login.status, 202);
    const otp = mail.at(-1).text.match(/\b\d{6}\b/)[0];
    const loggedIn = await request('auth/login/verify', null, 'POST', { challengeId: login.body.challengeId, otp });
    assert.equal(loggedIn.status, 200);
    assert.equal(loggedIn.body.user.role, 'SUPER_ADMIN');

    process.env.SUPER_ADMIN_LOCAL_PASSWORD_ONLY = 'true';
    const sentCount = mail.length;
    assert.equal((await request('auth/login', null, 'POST', { ...credentials, password: 'wrong-password' })).status, 401);
    const localLogin = await request('auth/login', null, 'POST', credentials);
    assert.equal(localLogin.status, 200);
    assert.equal(localLogin.body.user.role, 'SUPER_ADMIN');
    assert.ok(localLogin.body.token);
    assert.equal(mail.length, sentCount);

    const forwardedLogin = await request('auth/login', null, 'POST', credentials, { 'X-Forwarded-For': '203.0.113.22' });
    assert.equal(forwardedLogin.body.code, 'LOGIN_OTP_REQUIRED');
    process.env.SUPER_ADMIN_EMAIL = 'other@example.invalid';
    assert.equal((await request('auth/login', null, 'POST', credentials)).body.code, 'LOGIN_OTP_REQUIRED');
    process.env.SUPER_ADMIN_EMAIL = environment.SUPER_ADMIN_EMAIL;
    process.env.NODE_ENV = 'production';
    assert.equal((await request('auth/login', null, 'POST', credentials)).body.code, 'LOGIN_OTP_REQUIRED');
    process.env.NODE_ENV = environment.NODE_ENV;
    process.env.SUPER_ADMIN_LOCAL_PASSWORD_ONLY = environment.SUPER_ADMIN_LOCAL_PASSWORD_ONLY;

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
    assert.equal((await query('SELECT submitted_by FROM payment_submissions WHERE id=40')).rows[0].submitted_by, null);
    const sent = await request('auth/register/send-otp', null, 'POST', { email: legacy.email });
    assert.equal(sent.status, 200);
    const verified = await request('auth/register/verify-otp', null, 'POST', {
      email: legacy.email, challengeId: sent.body.challengeId, otp: mail.at(-1).text.match(/\b\d{6}\b/)[0],
    });
    assert.equal(verified.status, 200);
    assert.deepEqual(verified.body.units.map(unit => Object.keys(unit).sort()), [['id', 'unitNumber'], ['id', 'unitNumber']]);
    const proofImage = await syntheticProof();
    const fields = {
      email: legacy.email, fullName: 'Legacy Resident', password, registrationToken: verified.body.registrationToken, requestedUnitId: 10,
    };
    assert.equal((await request('auth/register/privacy-notice')).body.notice.version, privacyAcknowledgment.privacyNoticeVersion);
    assert.equal((await request('auth/register', null, 'POST', withProof({ ...fields, privacyAcknowledged: false }, proofImage))).status, 400);
    assert.equal((await request('auth/register', null, 'POST', withProof({ ...fields, privacyNoticeVersion: 'old' }, proofImage))).status, 400);
    assert.equal((await request('auth/register', null, 'POST', withProof(fields))).status, 400);
    assert.equal((await request('auth/register', null, 'POST', withProof(fields, proofImage, 'sample.jpg'))).status, 400);
    assert.equal((await request('auth/register', null, 'POST', withProof(fields, Buffer.alloc(5 * 1024 * 1024 + 1)))).status, 413);
    assert.equal((await query('SELECT COUNT(*)::int AS count FROM resident_registration_proofs')).rows[0].count, 0);
    assert.equal((await query('SELECT 1 FROM users WHERE id=$1', [legacy.userId])).rows.length, 0);
    const reapplied = await request('auth/register', null, 'POST', withProof(fields, proofImage));
    assert.equal(reapplied.status, 201, JSON.stringify(reapplied.body));
    assert.notEqual(Number(reapplied.body.user.id), Number(legacy.userId));
    const renewed = (await request('registration-requests', 1)).body.requests[0];
    assert.notEqual(renewed.id, legacy.id);
    assert.equal(renewed.proofType, 'ID');
    assert.equal(renewed.proofMimeType, 'image/png');
    assert.equal(renewed.proofScanStatus, 'PENDING');
    const proofPath = `registration-requests/${renewed.id}/proof`;
    for (const actor of [2, 3, 5]) {
      assert.equal((await request(proofPath, actor)).status, 403);
      assert.equal((await request('admin/resident-records', actor)).status, 403);
    }
    assert.equal((await request(proofPath)).status, 401);
    assert.equal((await request(proofPath, 1)).status, 404);
    assert.equal((await request(`registration-requests/${renewed.id}/approve`, 1, 'POST', { ...choice, proofReviewed: true })).status, 409);
    process.env.REGISTRATION_PROOF_KEY = '40'.repeat(32);
    assert.equal(await processRegistrationProof(), true);
    assert.equal(await processRegistrationProof(), false);
    assert.equal((await request('registration-requests', 1)).body.requests[0].proofScanStatus, 'PENDING');
    assert.equal((await request(proofPath, 1)).status, 404);
    await query('UPDATE resident_registration_requests SET proof_scan_after=NOW() WHERE id=$1', [renewed.id]);
    Object.assign(process.env, scanner.configure);
    assert.equal(await processRegistrationProof(), true);
    assert.equal((await request('registration-requests', 1)).body.requests[0].proofScanStatus, 'CLEAN');
    const downloaded = await request(proofPath, 1);
    assert.equal(downloaded.status, 200);
    assert.equal(downloaded.headers.get('cache-control'), 'private, no-store');
    assert.equal(downloaded.headers.get('content-type'), 'image/png');
    assert.equal(downloaded.headers.get('x-content-type-options'), 'nosniff');
    const stored = (await query('SELECT ciphertext FROM resident_registration_proofs WHERE request_id=$1', [renewed.id])).rows[0];
    assert.notDeepEqual(Buffer.from(stored.ciphertext), Buffer.from(downloaded.body));
    const acknowledgement = (await query('SELECT privacy_notice_version,privacy_acknowledged_at FROM resident_registration_requests WHERE id=$1', [renewed.id])).rows[0];
    assert.equal(acknowledgement.privacy_notice_version, privacyAcknowledgment.privacyNoticeVersion);
    assert.ok(acknowledgement.privacy_acknowledged_at);

    const inbox = (await request('notifications', 5)).body.notifications;
    assert.equal(inbox.length, 2);
    const entry = new URL(inbox.find(item => item.title.includes('rejected')).href, 'https://example.invalid').searchParams.get('entry');
    const log = (await request(`audit-logs?entry=${entry}`, 5)).body.logs[0];
    assert.equal(log.remarks, 'No occupancy record');
    assert.equal(log.actorRole, 'ADMIN');
    assert.equal(log.context.target.email, legacy.email);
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

    assert.equal((await request(`registration-requests/${renewed.id}/reject`, 1, 'POST', { reason: 'Proof could not be verified' })).status, 200);
    assert.equal((await request(proofPath, 1)).status, 404);
    assert.equal((await query('SELECT COUNT(*)::int AS count FROM resident_registration_proofs')).rows[0].count, 0);
    await query('DELETE FROM registration_rate_limits');
    async function submitFreshProof(bytes = proofImage) {
      const sent = await request('auth/register/send-otp', null, 'POST', { email: legacy.email });
      assert.equal(sent.status, 200);
      const grant = await request('auth/register/verify-otp', null, 'POST', {
        email: legacy.email, challengeId: sent.body.challengeId, otp: mail.at(-1).text.match(/\b\d{6}\b/)[0],
      });
      assert.equal(grant.status, 200);
      assert.equal((await request('auth/register', null, 'POST', withProof({ ...fields, registrationToken: grant.body.registrationToken }, bytes))).status, 201);
    }
    await submitFreshProof(proofImage.subarray(0, 24));
    assert.equal(await processRegistrationProof(), true);
    const failed = (await request('registration-requests', 1)).body.requests[0];
    assert.equal(failed.proofScanStatus, 'FAILED');
    assert.equal((await query('SELECT COUNT(*)::int AS count FROM resident_registration_proofs')).rows[0].count, 0);
    assert.equal((await request(`registration-requests/${failed.id}/approve`, 1, 'POST', { unitId: 10, relationshipType: 'TENANT', proofReviewed: true })).status, 409);
    assert.equal((await request(`registration-requests/${failed.id}/reject`, 1, 'POST', { reason: 'File failed verification' })).status, 200);
    await submitFreshProof();
    const awaitingProofScan = (await request('registration-requests', 1)).body.requests[0];
    const ocrPath = 'registration-requests/' + awaitingProofScan.id + '/proof/ocr';
    assert.equal((await request(ocrPath, 1, 'POST')).status, 404);
    assert.equal(awaitingProofScan.proofOcrAvailable, false);
    process.env.REGISTRATION_PROOF_OCR_ENABLED = 'true';
    assert.equal((await request(ocrPath, 1, 'POST')).status, 404);
    for (const actor of [2, 5]) assert.equal((await request(ocrPath, actor, 'POST')).status, 403);
    assert.equal((await request(ocrPath, null, 'POST')).status, 401);
    const mockRead = t.mock.method(registrationProofOcr, 'read', async () => ({
      proofType: 'ID', fields: { printedName: 'Synthetic OCR Display', idNumber: null },
    }));
    const mockWarm = t.mock.method(registrationProofOcr, 'warm', () => {});
    assert.equal(await processRegistrationProof(), true);
    mockWarm.mock.resetCalls();
    const fresh = (await request('registration-requests', 1)).body.requests[0];
    assert.equal(fresh.proofOcrAvailable, true);
    assert.equal(mockWarm.mock.callCount(), 1);
    assert.equal(String(mockWarm.mock.calls[0].arguments[0]), String(fresh.id));
    assert.equal(mockRead.mock.callCount(), 0);
    const extracted = await request(ocrPath, 1, 'POST');
    assert.equal(extracted.headers.get('cache-control'), 'private, no-store');
    assert.equal(extracted.status, 200);
    assert.deepEqual(extracted.body, { proofType: 'ID', fields: { printedName: 'Synthetic OCR Display', idNumber: null } });
    const access = (await query("SELECT * FROM audit_logs WHERE action='VIEW_PROOF_OCR' AND actor_user_id=1")).rows;
    assert.equal(access.length, 1);
    assert.equal(JSON.stringify(access).includes('Synthetic OCR Display'), false);
    mockRead.mock.restore();
    mockWarm.mock.restore();
    const assign = { relationshipType: 'TENANT', unitId: 10 };
    assert.equal((await request(`registration-requests/${fresh.id}/approve`, 1, 'POST', assign)).status, 400);
    assert.equal((await request(`registration-requests/${fresh.id}/approve`, 1, 'POST', { ...assign, proofReviewed: true })).status, 200);
    const records = (await request('admin/resident-records?search=Unit%20305', 1)).body;
    assert.equal((await request(ocrPath, 1, 'POST')).status, 404);
    assert.equal(records.total, 1);
    assert.equal(Number(records.records[0].proofRequestId), Number(fresh.id));
    assert.equal(records.records[0].verification, 'PROOF_REVIEWED');
    assert.equal(records.records[0].assignments[0].unitNumber, '305');
    assert.equal(records.records[0].assignments[0].startDate, (await query("SELECT to_char((NOW() AT TIME ZONE 'Asia/Manila')::date,'YYYY-MM-DD') AS date")).rows[0].date);
    assert.equal((await request(`users/${fresh.userId}`, 5, 'DELETE', {})).status, 409);
    const freshAssignment = (await request('unit-assignments', 5)).body.assignments.find(row => Number(row.unitId) === 10);
    assert.equal((await request(`unit-assignments/${freshAssignment.id}`, 5, 'DELETE')).status, 200);
    const unassigned = (await request('admin/resident-records?search=Legacy', 1)).body.records[0];
    assert.deepEqual(unassigned.assignments, []);
    assert.equal((await request(`registration-requests/${fresh.id}/proof`, 1)).status, 200);
    assert.equal((await request(`users/${fresh.userId}`, 5, 'DELETE', {})).status, 200);
    assert.equal((await request(`registration-requests/${fresh.id}/proof`, 1)).status, 404);
    assert.equal((await query('SELECT COUNT(*)::int AS count FROM resident_registration_proofs')).rows[0].count, 0);
    assert.equal((await query("SELECT COUNT(*)::int AS count FROM audit_logs WHERE action='VIEW_PROOF' AND actor_user_id=1")).rows[0].count, 2);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await scanner.close();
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
