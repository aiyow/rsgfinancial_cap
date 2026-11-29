import { z } from 'zod';
import { isBillingDate } from './billing.js';
import { newPasswordSchema } from './passwords.js';

const registrationTokenSchema = z.string().regex(
  /^[A-Za-z0-9_-]{43}$/, 'Verify your email before creating an account.',
);
export const residentAssignmentFields = {
  relationshipType: z.enum(['OWNER', 'TENANT']),
  effectiveDate: z.string().refine(isBillingDate, 'Enter a valid effective date.'),
};

export function registrationSchema(extraFields) {
  const fields = {
    email: z.string().trim().toLowerCase().email().max(255),
    password: newPasswordSchema,
    registrationToken: registrationTokenSchema,
    ...extraFields,
  };
  const account = z.object({ fullName: z.string().trim().min(1).max(205), ...fields }).strict();
  const name = z.object({
    firstName: z.string().trim().min(1).max(100),
    middleInitial: z.string().refine(value => value === '' || (/^[A-Za-z]{1,2}\.?$/.test(value) && value === value.trim()),
      'MI must be 1–2 letters with an optional period at the end.').optional().default(''),
    lastName: z.string().trim().min(1).max(100),
    ...fields,
  }).strict().transform(({ firstName, middleInitial, lastName, ...details }) => ({
    fullName: [firstName, middleInitial, lastName].filter(Boolean).join(' '), ...details,
  }));
  return z.union([name, account]).pipe(account);
}

export function registrationConflict(message) {
  return Object.assign(new Error(message), { status: 409 });
}

// The caller owns the transaction and has created or locked the account.
export async function assignRegistrationUnit(client, resident, { unitId, relationshipType, effectiveDate }) {
  if (!resident.emailVerified || !resident.isActive) {
    throw registrationConflict('The resident must have a verified email and an active account before approval.');
  }
  const unit = (await client.query('SELECT unit_number FROM units WHERE id=$1 FOR KEY SHARE', [unitId])).rows[0];
  if (!unit) throw registrationConflict('That unit is no longer available. Choose another unit.');

  const { rows: assignments } = await client.query(`SELECT id, unit_id, relationship_type,
    to_char(start_date,'YYYY-MM-DD') AS start_date FROM unit_assignments
    WHERE user_id=$1 AND end_date IS NULL FOR UPDATE`, [resident.userId]);
  let assignment = assignments[0];
  if (assignment) {
    if (assignments.length !== 1 || String(assignment.unit_id) !== String(unitId)
        || assignment.relationship_type !== relationshipType || assignment.start_date !== effectiveDate) {
      throw registrationConflict('This resident already has a different assignment. Have it corrected in Unit Management before approving.');
    }
  } else {
    const { rows } = await client.query(`INSERT INTO unit_assignments
      (unit_id,user_id,relationship_type,start_date,is_primary_payer)
      VALUES ($1,$2,$3,$4,FALSE) RETURNING id`, [unitId, resident.userId, relationshipType, effectiveDate]);
    assignment = rows[0];
  }
  return { approvedUnitId: unitId, approvedUnitNumber: unit.unit_number, assignmentId: assignment.id, relationshipType, effectiveDate };
}
