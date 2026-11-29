import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { residentBillAccessSql, residentPaymentAccessSql, tenantBill } from '../services/residentAccess.js';

test('tenant bill and payment policies enforce the water period, resident, and assignment dates', async () => {
  const client = new PGlite();
  try {
    await client.exec(`CREATE TEMP TABLE unit_assignments (unit_id BIGINT, user_id BIGINT,
      relationship_type TEXT, start_date DATE, end_date DATE);
      CREATE TEMP TABLE unit_bills (id BIGINT, unit_id BIGINT, period_start_snapshot DATE,
        period_end_snapshot DATE, published_at TIMESTAMPTZ);
      CREATE TEMP TABLE bill_charges (unit_bill_id BIGINT, charge_type TEXT);
      CREATE TEMP TABLE payment_submissions (id BIGINT, unit_id BIGINT, submitted_by BIGINT,
        payment_purpose TEXT, submitted_at TIMESTAMPTZ, target_unit_bill_id BIGINT);
      INSERT INTO unit_assignments VALUES
        (1,10,'TENANT',DATE '2020-02-15',NULL),
        (1,11,'TENANT',DATE '2020-01-01',DATE '2020-02-14'),
        (1,12,'TENANT',(NOW() AT TIME ZONE 'Asia/Manila')::date+1,NULL),
        (1,13,'OWNER',DATE '2020-03-15',NULL);
      INSERT INTO unit_bills VALUES
        (1,1,'2020-02-01','2020-02-29',NOW()),
        (2,1,'2020-03-01','2020-03-31',NOW()),
        (3,1,'2020-04-01','2020-04-30',NOW()),
        (4,1,'2020-04-01','2020-04-30',NOW());
      INSERT INTO bill_charges VALUES (1,'WATER'),(2,'WATER'),(3,'WATER'),(4,'ASSOCIATION_DUES');
      INSERT INTO payment_submissions VALUES
        (1,1,11,'WATER','2020-04-02',3),
        (2,1,10,'WATER','2020-04-02',3),
        (3,1,10,'WATER','2020-04-02',2),
        (4,1,10,'ASSOCIATION_DUES','2020-04-02',3);`);
    const bills = async user => (await client.query(
      `SELECT id FROM unit_bills b WHERE ${residentBillAccessSql('$1')} ORDER BY id`, [user],
    )).rows.map(row => Number(row.id));
    const payments = async user => (await client.query(
      `SELECT id FROM payment_submissions ps WHERE ${residentPaymentAccessSql('$1')} ORDER BY id`, [user],
    )).rows.map(row => Number(row.id));
    assert.deepEqual(await bills(10), [3]);
    assert.deepEqual(await payments(10), [2]);
    assert.deepEqual(await bills(11), []);
    assert.deepEqual(await payments(11), []);
    assert.deepEqual(await bills(12), []);
    assert.deepEqual(await payments(12), []);
    assert.deepEqual(await bills(13), [1, 2, 3, 4]);
    assert.deepEqual(await payments(13), [1, 2, 3, 4]);
  } finally {
    await client.close();
  }
});

test('the tenant statement projection removes account information and private payment references', () => {
  const bill = tenantBill({
    payerName: 'Old Resident', payerEmail: 'old@example.invalid', invoiceNumber: 'old-reference',
    paymentNote: 'Old note', charges: [{ chargeType: 'WATER' }, { chargeType: 'ASSOCIATION_DUES' }],
    chargePayments: {
      WATER: { billedAmount: 200, approvedAmount: 50, remainingBalance: 150,
        invoiceReferences: ['old-reference'], payments: [{ paymentId: 123 }] },
      ASSOCIATION_DUES: { remainingBalance: 5000 },
    },
  }, 'Current Tenant', false);
  assert.equal(bill.payerName, 'Current Tenant');
  assert.equal(bill.payerEmail, null);
  assert.equal(bill.paymentNote, null);
  assert.deepEqual(bill.charges, [{ chargeType: 'WATER' }]);
  assert.deepEqual(bill.chargePayments.WATER.invoiceReferences, []);
  assert.deepEqual(bill.chargePayments.WATER.payments, []);
  assert.equal(bill.chargePayments.ASSOCIATION_DUES, undefined);
  assert.equal(bill.totalAmount, 200);
  assert.equal(bill.remainingBalance, 150);
});
