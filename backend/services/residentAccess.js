export const manilaTodaySql = "(NOW() AT TIME ZONE 'Asia/Manila')::date";

export function currentAssignmentSql(assignment, today = manilaTodaySql) {
  return `${assignment}.end_date IS NULL AND ${assignment}.start_date <= ${today}`;
}

export function waterPeriodSql(bill, end = false) {
  const date = end ? 'period_end_snapshot' : 'period_start_snapshot';
  return `(${bill}.${date} - INTERVAL '1 month')::date`;
}

export function assignmentBillAccessSql(assignment, bill, today = manilaTodaySql) {
  return `(${currentAssignmentSql(assignment, today)} AND (
    ${assignment}.relationship_type='OWNER' OR (
      ${assignment}.relationship_type='TENANT' AND
      ${waterPeriodSql(bill)} >= ${assignment}.start_date AND
      ${waterPeriodSql(bill, true)} <= ${today} AND
      EXISTS (SELECT 1 FROM bill_charges eligible_water
        WHERE eligible_water.unit_bill_id=${bill}.id AND eligible_water.charge_type='WATER')
    )))`;
}

export function residentBillAccessSql(userParameter, bill = 'b') {
  return `EXISTS (SELECT 1 FROM unit_assignments bill_access
    WHERE bill_access.unit_id=${bill}.unit_id AND bill_access.user_id=${userParameter}
      AND ${assignmentBillAccessSql('bill_access', bill)})`;
}

export function ownerUnitAccessSql(userParameter, unitExpression) {
  return `EXISTS (SELECT 1 FROM unit_assignments owner_access
    WHERE owner_access.unit_id=${unitExpression} AND owner_access.user_id=${userParameter}
      AND owner_access.relationship_type='OWNER' AND ${currentAssignmentSql('owner_access')})`;
}

export function residentPaymentAccessSql(userParameter, payment = 'ps') {
  return `EXISTS (SELECT 1 FROM unit_assignments payment_access
    WHERE payment_access.unit_id=${payment}.unit_id AND payment_access.user_id=${userParameter}
      AND ${currentAssignmentSql('payment_access')}
      AND (payment_access.relationship_type='OWNER' OR (
        payment_access.relationship_type='TENANT'
        AND ${payment}.submitted_by=${userParameter} AND ${payment}.payment_purpose='WATER'
        AND (${payment}.submitted_at AT TIME ZONE 'Asia/Manila')::date >= payment_access.start_date
        AND (${payment}.target_unit_bill_id IS NULL OR EXISTS (
          SELECT 1 FROM unit_bills payment_bill
          WHERE payment_bill.id=${payment}.target_unit_bill_id AND payment_bill.unit_id=${payment}.unit_id
            AND payment_bill.published_at IS NOT NULL AND ${assignmentBillAccessSql('payment_access', 'payment_bill')}
        ))
      )))`;
}

export function tenantWaterPaymentDetails(details) {
  return { WATER: { ...details?.WATER, invoiceReferences: [], payments: [], advanceBalance: 0,
    hasPendingPayment: Boolean(details?.WATER?.hasPendingPayment) } };
}

export function tenantBill(bill, residentName, hasPendingPayment) {
  const chargePayments = tenantWaterPaymentDetails(bill.chargePayments);
  const water = chargePayments.WATER;
  chargePayments.WATER.hasPendingPayment = Boolean(hasPendingPayment);
  const remaining = Number(water.remainingBalance || 0);
  const paid = Number(water.approvedAmount || 0);
  const paymentStatus = remaining <= 0 ? 'PAID' : paid > 0 ? 'PARTIAL' : 'UNPAID';
  return {
    ...bill,
    payerName: residentName,
    payerEmail: null,
    generationWarning: null,
    invoiceNumber: null,
    paymentNote: null,
    correctedBy: null,
    correctionReason: null,
    emailDelivery: null,
    chargePayments,
    ...(bill.charges ? { charges: bill.charges.filter(charge => charge.chargeType === 'WATER') } : {}),
    totalAmount: Number(water.billedAmount || 0),
    approvedAmount: paid,
    remainingBalance: remaining,
    advanceBalance: 0,
    latePenaltyAmount: 0,
    paymentStatus,
    allowedPaymentPurposes: ['WATER'],
    hasPendingPayment: Boolean(hasPendingPayment),
    hasPayablePendingPayment: Boolean(hasPendingPayment),
    payableBalance: remaining,
    payableApprovedAmount: paid,
    payablePaymentStatus: paymentStatus,
  };
}
