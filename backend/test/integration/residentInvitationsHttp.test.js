import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import express from 'express';
import jwt from 'jsonwebtoken';
import nodemailer from 'nodemailer';
import { Pool } from 'pg';
import pool from '../../config/db.js';
import errorHandler from '../../middleware/errorHandler.js';
import auditRoutes from '../../routes/auditLogRoutes.js';
import authRoutes from '../../routes/authRoutes.js';
import invitationRoutes from '../../routes/residentInvitationRoutes.js';
import { currentAssignmentSql, residentBillAccessSql } from '../../services/residentAccess.js';
import { privacyAcknowledgment } from '../fixtures/registrationProof.js';

const port = Number(process.env.INVITATION_TEST_DB_PORT);

test('residents can claim one-time links through the real OTP and assignment routes', {
  skip: !port && 'Set INVITATION_TEST_DB_PORT to a disposable local PostgreSQL server with an empty residens_invitation_test database',
}, async () => {
  const database = new Pool({ host: '127.0.0.1', port, database: 'residens_invitation_test', user: 'postgres' });
  const original = { query: pool.query, connect: pool.connect, transport: nodemailer.createTransport };
  const settings = {
    JWT_SECRET: 'fixture-registration-links-secret', CLIENT_URL: 'https://residents.example.invalid',
    SMTP_HOST: 'smtp.example.invalid', SMTP_USER: 'fixture', SMTP_PASSWORD: 'fixture',
    SMTP_FROM: 'fixture@example.invalid',
  };
  const previous = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  const password = 'StrongFixture7!xy';
  const mail = new Map();
  let server;
  try {
    const { rows: [empty] } = await database.query("SELECT to_regclass('public.users') IS NULL AS empty");
    assert.equal(empty.empty, true, 'Use a fresh disposable test database');
    await database.query(await readFile(new URL('../../database/schema.sql', import.meta.url), 'utf8'));
    const migrations = new URL('../../database/migrations/', import.meta.url);
    const filenames = (await readdir(migrations)).filter(name => /^\d{3}_.+\.sql$/.test(name)).sort();
    for (const filename of filenames) {
      await database.query(await readFile(new URL(filename, migrations), 'utf8'));
    }
    await database.query(`INSERT INTO units (id,unit_number,floor) VALUES (305,'305','3');
      INSERT INTO users (full_name,email,password_hash,email_verified,role,approval_status) VALUES
      ('Admin','admin@example.invalid','fixture',TRUE,'ADMIN','APPROVED'),
      ('Super Admin','super@example.invalid','fixture',TRUE,'SUPER_ADMIN','APPROVED'),
      ('Billing Associate','billing@example.invalid','fixture',TRUE,'COLLECTOR','APPROVED'),
      ('Resident','resident@example.invalid','fixture',TRUE,'RESIDENT','APPROVED');`);
    const { rows: [dates] } = await database.query(`SELECT
      to_char((NOW() AT TIME ZONE 'Asia/Manila')::date + 1, 'YYYY-MM-DD') AS future`);
    const { rows: actors } = await database.query('SELECT id,role FROM users');
    Object.assign(process.env, settings);
    nodemailer.createTransport = () => ({ async sendMail(message) { mail.set(message.to, message.text.match(/\b\d{6}\b/)[0]); return { accepted: [message.to] }; } });
    pool.query = database.query.bind(database);
    pool.connect = database.connect.bind(database);

    const app = express();
    app.use(express.json());
    app.use('/api/auth', authRoutes);
    app.use('/api/registration-links', invitationRoutes);
    app.use('/api/audit-logs', auditRoutes);
    app.use(errorHandler);
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    async function request(path, { role, payload, method = payload ? 'POST' : 'GET' } = {}) {
      const headers = payload ? { 'content-type': 'application/json' } : {};
      if (role) {
        const { id } = actors.find(actor => actor.role === role);
        headers.authorization = 'Bearer ' + jwt.sign({ id, authVersion: 0 }, settings.JWT_SECRET);
      }
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api/${path}`, {
        method, headers, body: payload ? JSON.stringify(payload) : undefined,
      });
      return { status: response.status, body: await response.json(), cache: response.headers.get('cache-control') };
    }
    const relationship = { relationshipType: 'TENANT', effectiveDate: dates.future };
    const links = 'registration-links/units/305';
    const sendCode = email => request('auth/register/send-otp', { payload: { email } });
    const verify = (email, challengeId, otp) => request('auth/register/verify-otp', { payload: { email, challengeId, otp } });
    const preview = invitationToken => request('registration-links/preview', { payload: { invitationToken } });
    const revoke = (id, role) => request(`registration-links/${id}/revoke`, { role, method: 'POST' });
    const redeem = (invitationToken, email, registrationToken, privacy = privacyAcknowledgment) => request('registration-links/redeem', {
      payload: { invitationToken, email, registrationToken, firstName: 'New', lastName: 'Resident', password, ...privacy },
    });
    const row = async (sql, values) => (await database.query(sql, values)).rows[0];
    const account = email => row('SELECT id,role,approval_status,email_verified,is_active FROM users WHERE email=$1', [email]);
    const grant = email => row('SELECT verified_token_hash FROM registration_challenges WHERE email=$1', [email]);
    async function issue(values = relationship) {
      const result = await request(links, { role: 'ADMIN', payload: values });
      assert.equal(result.status, 201, JSON.stringify(result.body));
      assert.equal(result.cache, 'private, no-store');
      const link = new URL(result.body.link);
      assert.equal(link.origin + link.pathname + link.search, settings.CLIENT_URL + '/register/invite');
      return { ...result.body.invitation, token: new URLSearchParams(link.hash.slice(1)).get('token') };
    }
    async function proveEmail(email, checkInvalid = false) {
      const sent = await sendCode(email);
      assert.equal(sent.status, 200, JSON.stringify(sent.body));
      const code = mail.get(email);
      assert.match(code, /^\d{6}$/);
      if (checkInvalid) {
        assert.equal((await verify(email, sent.body.challengeId, code === '123456' ? '654321' : '123456')).status, 400);
      }
      const verified = await verify(email, sent.body.challengeId, code);
      assert.equal(verified.status, 200, JSON.stringify(verified.body));
      return verified.body.registrationToken;
    }

    const first = await issue();
    assert.equal(Date.parse(first.expiresAt) - Date.parse(first.issuedAt), 86_400_000);
    const stored = await row('SELECT token_hash FROM resident_registration_invitations WHERE id=$1', [first.id]);
    assert.equal(stored.token_hash, createHash('sha256').update(first.token).digest('hex'));
    const listed = await request(links, { role: 'ADMIN' });
    assert.equal(listed.body.invitations[0].status, 'AVAILABLE');
    assert.equal('link' in listed.body, false);
    assert.doesNotMatch(JSON.stringify(listed.body), /token|hash/i);
    for (const role of [undefined, 'SUPER_ADMIN', 'COLLECTOR', 'RESIDENT']) {
      const expected = role ? 403 : 401;
      assert.equal((await request(links, { role })).status, expected);
      assert.equal((await request(links, { role, payload: relationship })).status, expected);
      assert.equal((await revoke(first.id, role)).status, expected);
    }
    const opened = await preview(first.token);
    assert.equal(opened.status, 200);
    assert.deepEqual(opened.body.invitation, { unitNumber: '305', ...relationship });
    assert.equal((await preview(first.token)).status, 200);
    const primary = 'maria@example.invalid';
    assert.equal((await redeem(first.token, primary, '0'.repeat(43))).status, 403);
    assert.equal(await account(primary), undefined);
    const primaryGrant = await proveEmail(primary, true);
    assert.equal((await redeem(first.token, primary, primaryGrant, {})).status, 400);
    const competitor = 'competitor@example.invalid';
    const competitorGrant = await proveEmail(competitor);
    const concurrent = await Promise.all([
      redeem(first.token, primary, primaryGrant),
      redeem(first.token, competitor, competitorGrant),
    ]);
    assert.deepEqual(concurrent.map(result => result.status).sort(), [201, 410], JSON.stringify(concurrent));
    const [winner, loser] = concurrent[0].status === 201 ? [primary, competitor] : [competitor, primary];
    const resident = await account(winner);
    assert.deepEqual(resident, { id: resident.id, role: 'RESIDENT', approval_status: 'APPROVED', email_verified: true, is_active: true });
    assert.equal(await account(loser), undefined);
    assert.ok((await grant(loser)).verified_token_hash);
    assert.equal(await grant(winner), undefined);
    const assignment = await row(`SELECT id, unit_id, relationship_type, start_date::text, is_primary_payer
      FROM unit_assignments WHERE user_id=$1`, [resident.id]);
    assert.deepEqual(assignment, { id: assignment.id, unit_id: '305', relationship_type: 'TENANT',
      start_date: dates.future, is_primary_payer: false });
    assert.equal((await row('SELECT COUNT(*)::int AS count FROM unit_assignments')).count, 1);
    const claimed = await row('SELECT assignment_id,privacy_notice_version,privacy_acknowledged_at FROM resident_registration_invitations WHERE id=$1', [first.id]);
    assert.equal(claimed.assignment_id, assignment.id);
    assert.equal(claimed.privacy_notice_version, privacyAcknowledgment.privacyNoticeVersion);
    assert.ok(claimed.privacy_acknowledged_at);
    assert.equal((await row('SELECT COUNT(*)::int AS count FROM resident_registration_proofs')).count, 0);
    assert.equal((await preview(first.token)).status, 410);
    const loserGrant = loser === primary ? primaryGrant : competitorGrant;
    assert.equal((await redeem(first.token, loser, loserGrant)).status, 410);
    assert.equal((await revoke(first.id, 'ADMIN')).status, 409);
    const login = await request('auth/login', { payload: { email: winner, password } });
    assert.equal(login.status, 202);
    const signedIn = await request('auth/login/verify', { payload: { challengeId: login.body.challengeId, otp: mail.get(winner) } });
    assert.equal(signedIn.status, 200);
    assert.equal(signedIn.body.user.role, 'RESIDENT');

    const revoked = await issue();
    assert.equal((await revoke(revoked.id, 'ADMIN')).body.invitation.status, 'REVOKED');
    assert.equal((await preview(revoked.token)).status, 410);
    assert.equal((await redeem(revoked.token, loser, loserGrant)).status, 410);
    const expired = await issue();
    await database.query("UPDATE resident_registration_invitations SET expires_at=NOW()-INTERVAL '1 second' WHERE id=$1", [expired.id]);
    assert.equal((await preview(expired.token)).status, 410);
    assert.equal((await redeem(expired.token, loser, loserGrant)).status, 410);

    const replacement = await issue({ relationshipType: 'OWNER', effectiveDate: '2020-03-01' });
    const existing = 'existing@example.invalid';
    const existingGrant = await proveEmail(existing);
    await database.query(`INSERT INTO users (full_name,email,password_hash,role,approval_status)
      VALUES ('Existing',$1,'fixture','RESIDENT','REJECTED')`, [existing]);
    assert.equal((await redeem(replacement.token, existing, existingGrant)).status, 409);
    assert.equal((await account(existing)).approval_status, 'REJECTED');
    assert.ok((await grant(existing)).verified_token_hash);
    assert.equal((await preview(replacement.token)).status, 200);

    const retryEmail = 'retry@example.invalid';
    const retryGrant = await proveEmail(retryEmail);
    await database.query(`ALTER TABLE unit_assignments ADD CONSTRAINT fixture_failed_assignment
      CHECK (relationship_type <> 'OWNER')`);
    assert.equal((await redeem(replacement.token, retryEmail, retryGrant)).status, 400);
    assert.equal(await account(retryEmail), undefined);
    assert.equal((await row('SELECT COUNT(*)::int AS count FROM unit_assignments')).count, 1);
    assert.equal((await preview(replacement.token)).status, 200);
    assert.ok((await grant(retryEmail)).verified_token_hash);
    await database.query('ALTER TABLE unit_assignments DROP CONSTRAINT fixture_failed_assignment');
    assert.equal((await redeem(replacement.token, retryEmail, retryGrant)).status, 201);
    assert.equal((await request(links, { role: 'ADMIN' })).body.invitations.find(entry => entry.id === expired.id).status, 'EXPIRED');

    const logs = await request('audit-logs?entity=RESIDENT_INVITATION', { role: 'SUPER_ADMIN' });
    assert.equal(logs.status, 200);
    assert.equal(logs.body.logs.length, 7);
    assert.ok(logs.body.logs.every(entry => entry.context.target.unitNumber === '305'));
    const changes = (await database.query(`SELECT action,actor_role_snapshot,actor_user_id,new_values
      FROM audit_logs WHERE entity_name='RESIDENT_INVITATION' ORDER BY id`)).rows;
    assert.deepEqual(changes.filter(entry => entry.action !== 'CREATE').map(entry => [entry.action, entry.actor_role_snapshot]),
      [['CLAIM', 'RESIDENT'], ['REVOKE', 'ADMIN'], ['CLAIM', 'RESIDENT']]);
    assert.equal(changes.find(entry => entry.action === 'CLAIM').actor_user_id, resident.id);
    assert.equal(JSON.stringify(changes).includes(first.token), false);

    await database.query(`INSERT INTO billing_periods(id,period_start,period_end,due_date,water_rate_per_cubic_m,
      association_dues_rate_per_sqm,created_by,status,period_type)
      VALUES (1,'2020-04-01','2020-04-30','2020-05-15',23,100,1,'FORWARDED','LIVE_BILLING');
      INSERT INTO unit_bills(id,unit_id,billing_period_id,generated_by,unit_number_snapshot,payer_name_snapshot,
        payer_email_snapshot,period_start_snapshot,period_end_snapshot,statement_date,due_date_snapshot,
        previous_reading_snapshot,current_reading_snapshot,published_at)
      VALUES (1,305,1,1,'305','Previous Resident','previous@example.invalid','2020-04-01','2020-04-30',
        '2020-05-01','2020-05-15',10,13,NOW());
      INSERT INTO bill_charges(unit_bill_id,charge_type,quantity,rate_applied,description)
      VALUES (1,'WATER',3,23,'Water consumption');`);
    const seesBill = id => row(`SELECT id FROM unit_bills b WHERE ${residentBillAccessSql('$1')}`, [id]);
    assert.equal(await seesBill(resident.id), undefined);
    const eligible = await row(`SELECT ${currentAssignmentSql('a', '$2::date - 1')} AS previous_day,
      ${currentAssignmentSql('a', '$2::date')} AS start_day FROM unit_assignments a WHERE id=$1`,
    [assignment.id, dates.future]);
    assert.deepEqual(eligible, { previous_day: false, start_day: true });
    await database.query("UPDATE unit_assignments SET start_date='2020-04-01' WHERE id=$1", [assignment.id]);
    assert.equal(await seesBill(resident.id), undefined, 'the water was used in March');
    await database.query("UPDATE unit_assignments SET start_date='2020-03-01' WHERE id=$1", [assignment.id]);
    assert.equal((await seesBill(resident.id)).id, '1');
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    pool.query = original.query;
    pool.connect = original.connect;
    nodemailer.createTransport = original.transport;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await database.end();
  }
});
