import { unlink } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import express from "express";
import { z } from "zod";
import pool from "../config/db.js";
import { allowRoles, requireAuth } from "../middleware/authMiddleware.js";
import { requireId, validateBody } from "../middleware/validate.js";
import { receiptUpload } from "../middleware/receiptUpload.js";
import { emptyReceiptAnalysis, inspectReceiptQuality, receiptDeliveryUrl, timeReceiptPhase } from "../services/receipts.js";
import { analyzeReceiptImages, cleanupReceiptImages, ensureReceiptImagesSchema, insertReceiptImages, mergeReceiptAnalyses, receiptHash, receiptImagesSelectSql, receiptTypeFromRequest, uploadReceiptImages } from '../services/receiptBatches.js';
import { writeAuditLog } from "../services/audit.js";

import { regeneratePrescriptiveRecommendations } from "../services/analytics.js";
import { createUserNotifications } from "../services/notifications.js";
import { currentAssignmentSql, ownerUnitAccessSql, residentBillAccessSql, residentPaymentAccessSql,
  tenantWaterPaymentDetails } from "../services/residentAccess.js";
import {
  createPaymentAllocations,
  previewPaymentAllocations,
  lockUnit,
  chargePaymentsSql,
  applyDueLatePenalties,
  billAppliedSql,
  billTotalSql,
  ensurePaymentLedgerSchema,
  getUnitCreditBalance,
  manualReference,
  cents,
  validateResidentPurpose,
  paymentResidentNameSql,
} from "../services/payments.js";

const router = express.Router();
const RECEIPT_PREVIEW_TTL_MS = 5 * 60_000;
const MAX_RECEIPT_PREVIEWS = 32;
const receiptPreviews = new Map();
const uploadDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../uploads/payment-proofs");
const paymentMethodSchema = z.enum(["GCASH", "BANK_TRANSFER", "CASH", "OTHER"]);
const purposeSchema = z.enum(['WATER', 'ASSOCIATION_DUES', 'COMBINED']);
const amountSchema = z.coerce.number().positive().refine((value) => { try { cents(value); return true; } catch { return false; } }, 'Use at most two decimal places.');
const paymentDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD format.').refine(value => {
  const parsed=new Date(`${value}T00:00:00Z`);
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0,10)===value && value<=today;
},'Use a valid payment date that is not in the future.');
const reviewSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("APPROVED"),
    verifiedAmount: amountSchema,
    paymentMethod: paymentMethodSchema,
    verifiedReferenceNo: z.string().trim().max(100).optional(),
    verifiedPaymentDate: paymentDateSchema,
    remarks: z.string().trim().max(1000).optional(),
  }).strict(),
  z.object({
    status: z.literal("REJECTED"),
    remarks: z.string().trim().min(3).max(1000),
  }).strict(),
]);
const manualPaymentSchema = z.object({
  targetBillId: z.coerce.number().int().positive().optional(),
  unitId: z.coerce.number().int().positive().optional(),
  paymentMethod: paymentMethodSchema,
  paymentPurpose: purposeSchema,
  amount: amountSchema,
  paymentDate: paymentDateSchema,
  referenceNo: z.string().trim().max(100).optional(),
  remarks: z.string().trim().max(1000).optional(),
}).strict().refine((body) => body.targetBillId || body.unitId, {
  message: "Choose an SOA or unit for the payment.",
});

const paymentApplicationSql = `COALESCE((SELECT ROUND(SUM(pa.amount_applied), 2) FROM payment_applications pa WHERE pa.payment_submission_id = ps.id), 0)`;
const unitAdvanceSql = `COALESCE((SELECT ROUND(SUM(up.verified_amount - COALESCE((SELECT SUM(upa.amount_applied) FROM payment_applications upa WHERE upa.payment_submission_id = up.id), 0)), 2)
  FROM payment_submissions up WHERE up.unit_id = ps.unit_id AND up.review_status = 'APPROVED'), 0)`;
const paymentSelect = viewer => `SELECT ${viewer ? `${ownerUnitAccessSql(viewer, 'ps.unit_id')} AS "ownerAccess",` : ''}
  ps.id, ps.official_receipt_no AS "officialReceiptNo", ps.target_unit_bill_id AS "targetBillId", ps.submitted_by AS "submittedBy",
  ps.payment_purpose AS "paymentPurpose", ${chargePaymentsSql} AS "chargePayments",
  COALESCE((SELECT jsonb_agg(jsonb_build_object('chargeType',a.charge_type,'allocatedAmount',a.allocated_amount,'invoiceNumber',a.invoice_number,
    'appliedAmount',COALESCE((SELECT SUM(x.amount_applied) FROM payment_applications x WHERE x.charge_allocation_id=a.id),0)))
    FROM payment_charge_allocations a WHERE a.payment_submission_id=ps.id),'[]'::jsonb) AS allocations,
  ps.unit_id AS "unitId", ps.entry_type AS "entryType", ps.payment_method AS "paymentMethod",
  ps.receipt_original_name AS "receiptOriginalName", ps.receipt_mime_type AS "receiptMimeType",
  ps.receipt_type AS "receiptType", ps.ocr_status AS "ocrStatus", ps.ocr_details AS "ocrDetails", ${receiptImagesSelectSql} AS "receiptImages",
  ps.ocr_raw_text AS "ocrRawText", ps.ocr_confidence AS "ocrConfidence",
  ps.ocr_quality_status AS "ocrQualityStatus", ps.ocr_amount AS "ocrAmount",
  ps.ocr_reference_no AS "ocrReferenceNo", ps.ocr_payment_date AS "ocrPaymentDate",
  ps.review_status AS "reviewStatus", ps.reviewed_by AS "reviewedBy", ps.reviewed_at AS "reviewedAt",
  ps.verified_amount AS "verifiedAmount", ps.verified_reference_no AS "verifiedReferenceNo",
  ps.verified_payment_date AS "verifiedPaymentDate", ps.remarks, ps.submitted_at AS "submittedAt",
  COALESCE(b.unit_number_snapshot, u.unit_number) AS "unitNumber", b.due_date_snapshot AS "dueDate", b.published_at AS "publishedAt",
  COALESCE(submitter.full_name, 'Deleted user') AS "submittedByName",
  ${paymentResidentNameSql} AS "residentName",
  COALESCE(reviewer.full_name, 'Deleted user') AS "reviewedByName",
  ${billTotalSql} AS "billTotal", ${billAppliedSql} AS "approvedTotal",
  ${paymentApplicationSql} AS "appliedAmount",
  GREATEST(COALESCE(ps.verified_amount, 0) - ${paymentApplicationSql}, 0) AS "unappliedAmount",
  ${unitAdvanceSql} AS "unitAdvanceBalance",
  GREATEST(${billTotalSql} - ${billAppliedSql}, 0) AS "remainingBalance",
  CASE WHEN b.id IS NULL THEN 'ADVANCE'
    WHEN ${billAppliedSql} >= ${billTotalSql} AND ${billTotalSql} > 0 THEN 'PAID'
    WHEN ${billAppliedSql} > 0 THEN 'PARTIAL'
    WHEN b.due_date_snapshot < CURRENT_DATE THEN 'OVERDUE' ELSE 'UNPAID' END AS "paymentStatus"
  FROM payment_submissions ps
  LEFT JOIN unit_bills b ON b.id = ps.target_unit_bill_id
  LEFT JOIN units u ON u.id = ps.unit_id
  LEFT JOIN users submitter ON submitter.id = ps.submitted_by
  LEFT JOIN users reviewer ON reviewer.id = ps.reviewed_by`;

function paymentAccess(req, params, conditions) {
  if (req.user.role === "RESIDENT") {
    params.push(req.user.id);
    const viewer = `$${params.length}`;
    conditions.push(residentPaymentAccessSql(viewer));
    return viewer;
  } else if (req.user.role === "COLLECTOR" || req.user.role === "SUPER_ADMIN") {
    conditions.push("ps.review_status = 'APPROVED'");
  }
}

function presentPayment({ ownerAccess, ...payment }) {
  if (ownerAccess !== false) return payment;
  const chargePayments = tenantWaterPaymentDetails(payment.chargePayments);
  const water = chargePayments.WATER;
  water.hasPendingPayment = payment.reviewStatus === 'PENDING';
  const paymentStatus = !payment.targetBillId ? 'ADVANCE'
    : Number(water.remainingBalance) <= 0 ? 'PAID'
      : Number(water.approvedAmount) > 0 ? 'PARTIAL' : 'UNPAID';
  return { ...payment, chargePayments, unitAdvanceBalance: null, billTotal: water.billedAmount,
    approvedTotal: water.approvedAmount, remainingBalance: water.remainingBalance,
    residentName: payment.submittedByName, paymentStatus };
}

async function residentBill(id, userId, client = pool) {
  const result = await client.query(
    `SELECT b.id, b.unit_id AS "unitId",
      ${billTotalSql} AS total,
      ${billAppliedSql} AS approved
      , ${chargePaymentsSql} AS "chargePayments"
     FROM unit_bills b
     WHERE b.id = $1 AND b.published_at IS NOT NULL
       AND ${residentBillAccessSql('$2')}`,
    [id, userId],
  );
  return result.rows[0];
}

function forgetReceiptPreview(key) {
  clearTimeout(receiptPreviews.get(key)?.timer);
  receiptPreviews.delete(key);
}

function receiptPreviewKey(req, receiptType, hashes) {
  return JSON.stringify([req.user.id, req.resourceId, receiptType, hashes]);
}

async function previewReceipt(req, res) {
  const hashes = req.files.map(file => receiptHash(file.buffer));
  const receiptType = receiptTypeFromRequest(req.body.receiptType);
  if (!hashes.length) { res.status(400).json({ message: "Choose one or two receipt images." }); return null; }
  if (new Set(hashes).size !== hashes.length) {
    res.status(400).json({ message: 'The same image was selected twice. Choose different screenshots of the same payment.' });
    return null;
  }
  // Reuse only a server-generated preview for the same resident, bill, type and ordered image bytes.
  const key = receiptPreviewKey(req, receiptType, hashes);
  const cached = receiptPreviews.get(key);
  const timing = res.locals.receiptOcrTiming;
  if (timing) timing.cacheHit = Boolean(cached);
  if (cached) return cached.analysis;
  try {
    const analysis = await analyzeReceiptImages(req.files, receiptType, undefined, { timing });
    if (analysis.quality.status === 'GOOD') {
      forgetReceiptPreview(key);
      if (receiptPreviews.size >= MAX_RECEIPT_PREVIEWS) {
        forgetReceiptPreview(receiptPreviews.keys().next().value);
      }
      const timer = setTimeout(() => forgetReceiptPreview(key), RECEIPT_PREVIEW_TTL_MS).unref();
      receiptPreviews.set(key, { analysis, timer });
    }
    if (timing && analysis.quality.status !== 'GOOD') timing.code = 'OCR_QUALITY_REJECTED';
    return analysis;
  } catch (error) {
    if (timing) timing.code = error.code || 'OCR_WORKER_ERROR';
    if (error.code !== 'OCR_UNREADABLE') {
      // A recognition outage should still let a valid receipt enter Admin review.
      const images = [];
      try {
        for (const file of req.files) {
          const quality = await timeReceiptPhase(timing, 'preprocessMs', () => inspectReceiptQuality(file.buffer));
          images.push(emptyReceiptAnalysis(quality, ['Automatic recognition is unavailable. Admin will check the receipt.']));
        }
        const analysis = mergeReceiptAnalyses(images, receiptType);
        if (timing && analysis.quality.status !== 'GOOD') timing.code = 'OCR_QUALITY_REJECTED';
        return analysis;
      } catch (qualityError) {
        if (timing) timing.code = qualityError.code || 'OCR_UNREADABLE';
      }
    }
    res.status(400).json({ message: "The uploaded file is not a readable JPEG/JPG or PNG image." });
    return null;
  }
}

router.use("/bills/:id/preview", (req, res, next) => {
  if (req.method !== 'POST' || req.path !== '/') return next();
  const started = performance.now();
  const timing = { uploadValidationMs: 0, databaseMs: 0, preprocessMs: 0, queueMs: 0, workerInitMs: 0, recognitionMs: 0 };
  res.locals.receiptOcrTiming = timing;
  res.once('finish', () => {
    const { imageTimings = [], ...totals } = timing;
    const phases = Object.fromEntries(Object.entries(totals).map(([key, value]) => [key,
      typeof value === 'number' ? Math.round(value) : value]));
    for (const metrics of imageTimings) console.info('Receipt OCR preview image', metrics);
    console.info('Receipt OCR preview', { ...phases, imageCount: req.files?.length ?? 0,
      status: res.statusCode, totalMs: Math.round(performance.now() - started) });
  });
  return next();
});

router.use(requireAuth, allowRoles("SUPER_ADMIN", "ADMIN", "COLLECTOR", "RESIDENT"));
router.use(async (req, res, next) => {
  try {
    await timeReceiptPhase(res.locals.receiptOcrTiming, 'databaseMs', async () => {
      await ensurePaymentLedgerSchema(pool);
      await ensureReceiptImagesSchema(pool);
      await applyDueLatePenalties(pool);
    });
    return next();
  } catch (error) {
    return next(error);
  }
});

router.post("/bills/:id/preview", allowRoles("RESIDENT"), requireId, receiptUpload, async (req, res, next) => {
  try {
    const bill = await timeReceiptPhase(res.locals.receiptOcrTiming, 'databaseMs', async () => {
      const current = await residentBill(req.resourceId, req.user.id);
      if (current) await validateResidentPurpose(pool, current, req.user.id, req.body.paymentPurpose);
      return current;
    });
    if (!bill) return res.status(404).json({ message: "Published SOA not found." });
    const analysis = await previewReceipt(req, res);
    if (!analysis) return undefined;
    if (analysis.quality.status !== "GOOD") {
      return res.status(422).json({
        message: `Image ${analysis.quality.imagePosition} is blurred or too small. Please replace it with a clearer image and try again.`,
        analysis,
      });
    }
    return res.json({
      message: analysis.complete ? "Receipt is clear and all payment fields were detected." : "Receipt is clear, but some fields could not be detected. Admin will verify the image manually.",
      analysis,
    });
  } catch (error) { return next(error); }
});

router.post("/bills/:id", allowRoles("RESIDENT"), requireId, receiptUpload, async (req, res, next) => {
  let uploadedReceipts = [];
  let client;
  try {
    const bill = await residentBill(req.resourceId, req.user.id);
    if (!bill) return res.status(404).json({ message: "Published SOA not found." });
    await validateResidentPurpose(pool, bill, req.user.id, req.body.paymentPurpose);
    if (Number(bill.approved) >= Number(bill.total) && Number(bill.total) > 0) {
      return res.status(409).json({ message: "This SOA is already fully paid." });
    }
    const receiptType = receiptTypeFromRequest(req.body.receiptType);
    const hashes = req.files.map(file => receiptHash(file.buffer));
    if (new Set(hashes).size !== hashes.length) {
      return res.status(400).json({ message: 'The same image was selected twice. Choose different screenshots of the same payment.' });
    }
    const digest = hashes[0];
    const duplicate = await pool.query(`SELECT id FROM payment_submissions WHERE receipt_sha256 = ANY($1::text[])
      UNION ALL SELECT payment_submission_id AS id FROM payment_receipt_images WHERE sha256 = ANY($1::text[]) LIMIT 1`, [hashes]);
    if (duplicate.rows[0]) return res.status(409).json({ message: "This receipt image was already submitted." });
    // Older clients may already have run preview. Reuse that result if present.
    // New submissions only check image quality here. OCR runs after the commit.
    const analysis = receiptPreviews.get(receiptPreviewKey(req, receiptType, hashes))?.analysis;
    if (!analysis) {
      const quality = await Promise.all(req.files.map(file => inspectReceiptQuality(file.buffer)));
      const poorImage = quality.findIndex(image => image.status !== 'GOOD');
      if (poorImage !== -1) {
        return res.status(422).json({ message: `Image ${poorImage + 1} is blurred or too small. Please replace it with a clearer image and try again.` });
      }
    }
    const ocrStatus = analysis ? 'COMPLETED' : 'QUEUED';

    uploadedReceipts = await uploadReceiptImages(req.files);
    const uploadedReceipt = uploadedReceipts[0];
    client = await pool.connect();
    await client.query("BEGIN");
    await lockUnit(client, bill.unitId);
    const currentBill = await residentBill(req.resourceId, req.user.id, client);
    if (!currentBill) throw Object.assign(new Error('Published SOA not found.'), { status: 404 });
    await validateResidentPurpose(client, currentBill, req.user.id, req.body.paymentPurpose);
    if (Number(currentBill.approved) >= Number(currentBill.total) && Number(currentBill.total) > 0) {
      throw Object.assign(new Error('This SOA is already fully paid.'), { status: 409 });
    }
    const result = await client.query(
      `INSERT INTO payment_submissions
        (unit_id, submitted_by, target_unit_bill_id, receipt_path, receipt_storage, receipt_cloudinary_public_id,
         receipt_original_name, receipt_mime_type, receipt_sha256,
         ocr_raw_text, ocr_confidence, ocr_quality_status, ocr_amount, ocr_reference_no, ocr_payment_date,
         payment_purpose, receipt_type, ocr_details, ocr_status, ocr_available_at)
       VALUES ($1, $2, $3, $4, 'CLOUDINARY', $5, $6, $7, $8, $9, $10, 'GOOD', $11, $12, $13, $14, $15, $16::jsonb,
         $17, CASE WHEN $17 = 'QUEUED' THEN NOW() ELSE NULL END)
       RETURNING id`,
      [bill.unitId, req.user.id, req.resourceId, uploadedReceipt.publicId, uploadedReceipt.publicId,
        req.file.originalname.slice(0, 255), req.file.mimetype, digest,
        analysis?.rawText ?? '', analysis?.confidence ?? null, analysis?.amount ?? null, analysis?.referenceNo ?? null,
        analysis?.paymentDate ?? null, req.body.paymentPurpose, receiptType,
        JSON.stringify(analysis ? { detectedReceiptType: analysis.detectedReceiptType, warnings: analysis.warnings,
          additionalReferences: analysis.additionalReferences } : {}), ocrStatus],
    );
    await insertReceiptImages(client, result.rows[0].id, req.files, uploadedReceipts, analysis);
    await writeAuditLog({
      client,
      actorUserId: req.user.id,
      entityName: "PAYMENT_SUBMISSION",
      entityId: result.rows[0].id,
      action: "SUBMIT",
      newValues: {
        targetBillId: req.resourceId,
        paymentPurpose: req.body.paymentPurpose,
        receiptOriginalName: req.file.originalname.slice(0, 255),
        receiptType,
        ocrStatus,
        receiptImages: req.files.map((file, index) => ({ position: index + 1, originalFilename: file.originalname.slice(0, 255) })),
        receiptStorage: "CLOUDINARY",
        ...(analysis && { ocrAmount: analysis.amount, ocrReferenceNo: analysis.referenceNo, ocrPaymentDate: analysis.paymentDate }),
      },
    });
    const recipients = await client.query(
      `SELECT id, role
       FROM users
       WHERE is_active = TRUE AND role IN ('ADMIN', 'COLLECTOR')`,
    );
    await createUserNotifications(client, recipients.rows.map((recipient) => ({
      recipientUserId: recipient.id,
      type: "PAYMENT_SUBMITTED",
      title: "New payment proof submitted",
      message: "A resident submitted a payment proof for review.",
      href: recipient.role === "ADMIN" ? `/admin/payments/${result.rows[0].id}` : "/collector/payments",
      dedupeKey: `payment-submitted-${result.rows[0].id}`,
    })));
    await client.query("COMMIT");
    return res.status(201).json({ message: "Payment proof submitted for Admin verification.",
      paymentId: result.rows[0].id, ocrStatus, ...(analysis && { analysis }) });
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    await cleanupReceiptImages(uploadedReceipts);
    return next(error);
  } finally {
    client?.release();
  }
});

router.get("/credits", allowRoles("ADMIN", "RESIDENT"), async (req, res, next) => {
  try {
    const params = [];
    const conditions = [];
    if (req.user.role === "RESIDENT") {
      params.push(req.user.id);
      conditions.push(`EXISTS (SELECT 1 FROM unit_assignments access
        WHERE access.unit_id = u.id AND access.user_id = $1 AND ${currentAssignmentSql('access')})`);
    }
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const result = await pool.query(
      `SELECT u.id AS "unitId", u.unit_number AS "unitNumber",
        COALESCE(SUM(a.allocated_amount - COALESCE((SELECT SUM(x.amount_applied) FROM payment_applications x WHERE x.charge_allocation_id=a.id),0)),0) AS "advanceBalance",
        COALESCE(SUM(a.allocated_amount - COALESCE((SELECT SUM(x.amount_applied) FROM payment_applications x WHERE x.charge_allocation_id=a.id),0)) FILTER(WHERE a.charge_type='WATER'),0) AS "waterAdvance",
        COALESCE(SUM(a.allocated_amount - COALESCE((SELECT SUM(x.amount_applied) FROM payment_applications x WHERE x.charge_allocation_id=a.id),0)) FILTER(WHERE a.charge_type='ASSOCIATION_DUES'),0) AS "associationAdvance"
       FROM units u
       LEFT JOIN payment_submissions ps ON ps.unit_id = u.id AND ps.review_status = 'APPROVED'
         ${params.length ? `AND ${residentPaymentAccessSql('$1')}` : ''}
       LEFT JOIN payment_charge_allocations a ON a.payment_submission_id=ps.id
       ${where}
       GROUP BY u.id, u.unit_number
       ORDER BY u.unit_number`,
      params,
    );
    return res.json({ credits: result.rows });
  } catch (error) { return next(error); }
});

router.post('/allocation-preview', allowRoles('ADMIN'), async (req,res,next)=>{
  let client;
  try {
    const body=z.object({paymentId:z.coerce.number().int().positive().optional(),targetBillId:z.coerce.number().int().positive().optional(),
      unitId:z.coerce.number().int().positive().optional(),paymentPurpose:purposeSchema,amount:amountSchema,paymentDate:paymentDateSchema}).strict().parse(req.body);
    client=await pool.connect(); await client.query('BEGIN');
    let unitId=body.unitId, billId=body.targetBillId, purpose=body.paymentPurpose;
    if(body.paymentId) {
      const payment=(await client.query('SELECT unit_id,target_unit_bill_id,payment_purpose,review_status FROM payment_submissions WHERE id=$1',[body.paymentId])).rows[0];
      if(!payment || payment.review_status!=='PENDING') throw Object.assign(new Error('Pending payment not found.'),{status:404});
      unitId=payment.unit_id; billId=payment.target_unit_bill_id; purpose=payment.payment_purpose;
    } else if(billId) unitId=(await client.query('SELECT unit_id FROM unit_bills WHERE id=$1',[billId])).rows[0]?.unit_id;
    if(!unitId) throw Object.assign(new Error('Choose a valid SOA or unit.'),{status:400});
    await lockUnit(client,unitId);
    const allocations=await previewPaymentAllocations(client,{unit_id:unitId,target_unit_bill_id:billId,payment_purpose:purpose,
      verified_amount:body.amount,verified_payment_date:body.paymentDate});
    await client.query('ROLLBACK');
    return res.json({allocations,paymentPurpose:purpose,message:'Designated amounts; excess remains advance in that category. Only the selected SOA is settled. Balances are rechecked when approving.'});
  } catch(error) { if(client) await client.query('ROLLBACK').catch(()=>{}); return next(error); }
  finally { client?.release(); }
});

router.post("/manual", allowRoles("ADMIN"), validateBody(manualPaymentSchema), async (req, res, next) => {
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    const body = req.validatedBody;
    let unitId = body.unitId || null;
    let billId = body.targetBillId || null;
    if (billId) {
      const bill = await client.query("SELECT id, unit_id FROM unit_bills WHERE id = $1", [billId]);
      if (!bill.rows[0]) {
        await client.query("ROLLBACK");
        return res.status(404).json({ message: "SOA not found." });
      }
      unitId = Number(bill.rows[0].unit_id);
      } else {
      const unit = await client.query("SELECT id FROM units WHERE id = $1", [unitId]);
      if (!unit.rows[0]) {
        await client.query("ROLLBACK");
        return res.status(404).json({ message: "Unit not found." });
      }
    }

    await lockUnit(client, unitId);

    const placeholderReference = body.referenceNo || `TEMP-${crypto.randomUUID()}`;
    const result = await client.query(
      `INSERT INTO payment_submissions
        (unit_id, submitted_by, target_unit_bill_id, entry_type, payment_method, review_status,
         reviewed_by, reviewed_at, verified_amount, verified_reference_no, verified_payment_date, remarks, payment_purpose)
       VALUES ($1, $2, $3, 'MANUAL', $4, 'APPROVED', $2, NOW(), $5, $6, $7, $8, $9)
       RETURNING id, official_receipt_no AS "officialReceiptNo"`,
      [unitId, req.user.id, billId, body.paymentMethod, body.amount, placeholderReference, body.paymentDate, body.remarks || null, body.paymentPurpose],
    );
    const paymentId = result.rows[0].id;
    const verifiedReferenceNo = body.referenceNo || manualReference(body.paymentMethod, paymentId);
    if (!body.referenceNo) {
      await client.query("UPDATE payment_submissions SET verified_reference_no = $2 WHERE id = $1", [paymentId, verifiedReferenceNo]);
    }
    const allocations = await createPaymentAllocations(client, paymentId);
    const advanceBalance = await getUnitCreditBalance(client, unitId);
    await writeAuditLog({
      client,
      actorUserId: req.user.id,
      entityName: "PAYMENT_SUBMISSION",
      entityId: paymentId,
      action: "CREATE_MANUAL",
      newValues: {
        unitId,
        targetBillId: billId,
        paymentMethod: body.paymentMethod,
        amount: body.amount,
        paymentPurpose: body.paymentPurpose, allocations,
        officialReceiptNo: result.rows[0].officialReceiptNo,
        verifiedReferenceNo,
        paymentDate: body.paymentDate,
        advanceBalance,
      },
      remarks: body.remarks || null,
    });
    await regeneratePrescriptiveRecommendations(client);
    await client.query("COMMIT");
    return res.status(201).json({
      message: billId ? "Manual payment recorded and applied to the SOA." : "Advance payment recorded for the unit.",
      paymentId,
      officialReceiptNo: result.rows[0].officialReceiptNo,
      advanceBalance,
    });
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    if (error?.code === "23505") return res.status(409).json({ message: "That payment reference number was already approved." });
    return next(error);
  } finally { client?.release(); }
});

router.get("/", async (req, res, next) => {
  try {
    const params = [];
    const conditions = [];
    const viewer = paymentAccess(req, params, conditions);
    if (req.query.status) {
      const status = String(req.query.status).toUpperCase();
      if (!["PENDING", "APPROVED", "REJECTED"].includes(status)) return res.status(400).json({ message: "Invalid payment status filter." });
      params.push(status);
      conditions.push(`ps.review_status = $${params.length}`);
    }
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const select = req.user.role === 'SUPER_ADMIN'
      ? `SELECT ps.id, ps.unit_id AS "unitId", ps.review_status AS "reviewStatus",
          ps.verified_payment_date AS "verifiedPaymentDate", ps.reviewed_at AS "reviewedAt",
          ps.submitted_at AS "submittedAt" FROM payment_submissions ps`
      : paymentSelect(viewer);
    const result = await pool.query(`${select} ${where} ORDER BY ps.submitted_at DESC`, params);
    return res.json({ payments: result.rows.map(presentPayment) });
  } catch (error) { return next(error); }
});

router.patch('/:id/invoice-references', allowRoles('ADMIN', 'COLLECTOR'), requireId, async (req, res, next) => {
  let client;
  try {
    const body = z.object({ invoices: z.array(z.object({
      chargeType: z.enum(['WATER','ASSOCIATION_DUES']), invoiceNumber: z.string().trim().max(100).nullable(),
    }).strict()).min(1).max(2) }).strict().parse(req.body);
    if (new Set(body.invoices.map(row => row.chargeType)).size !== body.invoices.length) {
      return res.status(400).json({ message: 'Enter each category only once.' });
    }
    client = await pool.connect();
    await client.query('BEGIN');
    const payment = (await client.query('SELECT unit_id,review_status FROM payment_submissions WHERE id=$1', [req.resourceId])).rows[0];
    if (!payment) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'Payment not found.' }); }
    await lockUnit(client, payment.unit_id);
    if (payment.review_status !== 'APPROVED') { await client.query('ROLLBACK'); return res.status(409).json({ message: 'Invoice entry is for approved payments only.' }); }
    const before = (await client.query('SELECT charge_type AS "chargeType",invoice_number AS "invoiceNumber" FROM payment_charge_allocations WHERE payment_submission_id=$1 ORDER BY charge_type', [req.resourceId])).rows;
    for (const row of body.invoices) {
      if (!before.some(existing => existing.chargeType === row.chargeType)) throw Object.assign(new Error('This payment has no allocation for that category.'), { status: 400 });
      await client.query('UPDATE payment_charge_allocations SET invoice_number=$3 WHERE payment_submission_id=$1 AND charge_type=$2', [req.resourceId,row.chargeType,row.invoiceNumber || null]);
    }
    await writeAuditLog({ client, actorUserId: req.user.id, entityName: 'PAYMENT_SUBMISSION', entityId: req.resourceId,
      action: 'EDIT_INVOICES', oldValues: { invoices: before }, newValues: { invoices: (await client.query('SELECT charge_type AS "chargeType",invoice_number AS "invoiceNumber" FROM payment_charge_allocations WHERE payment_submission_id=$1 ORDER BY charge_type', [req.resourceId])).rows } });
    await client.query('COMMIT');
    const result = await pool.query(`${paymentSelect()} WHERE ps.id=$1`, [req.resourceId]);
    return res.json({ message: 'Issued invoice references saved.', payment: result.rows[0] });
  } catch (error) { if (client) await client.query('ROLLBACK').catch(() => {}); return next(error); }
  finally { client?.release(); }
});

async function deliverReceipt(req, res, next) {
  try {
    const params = [req.resourceId];
    const conditions = ["ps.id = $1"];
    paymentAccess(req, params, conditions);
    conditions.push("ps.entry_type = 'RECEIPT_UPLOAD'");
    const imageId = req.params.imageId;
    if (imageId && !/^[1-9]\d{0,17}$/.test(imageId)) return res.status(404).json({ message: 'Receipt not found.' });
    if (imageId) {
      params.push(imageId);
      conditions.push(`image.id = $${params.length}`);
    }
    const result = await pool.query(
      imageId
        ? `SELECT image.path AS receipt_path, image.storage AS receipt_storage,
            image.cloudinary_public_id AS receipt_cloudinary_public_id, image.mime_type AS receipt_mime_type
           FROM payment_submissions ps JOIN payment_receipt_images image ON image.payment_submission_id = ps.id
           WHERE ${conditions.join(' AND ')}`
        : `SELECT ps.receipt_path, ps.receipt_storage, ps.receipt_cloudinary_public_id, ps.receipt_mime_type
           FROM payment_submissions ps WHERE ${conditions.join(" AND ")}`,
      params,
    );
    if (!result.rows[0]) return res.status(404).json({ message: "Receipt not found." });
    const receipt = result.rows[0];
    res.set("Cache-Control", "private, no-store");
    if (receipt.receipt_storage === "CLOUDINARY") {
      const response = await fetch(receiptDeliveryUrl(receipt.receipt_cloudinary_public_id));
      if (!response.ok || !response.body) {
        console.error(`Cloudinary receipt ${receipt.receipt_cloudinary_public_id} could not be retrieved: ${response.status}`);
        return res.status(404).json({ message: "Receipt not found." });
      }
      res.type(receipt.receipt_mime_type);
      await pipeline(Readable.fromWeb(response.body), res);
      return undefined;
    }
    const filePath = path.join(uploadDirectory, path.basename(receipt.receipt_path));
    res.type(receipt.receipt_mime_type);
    return res.sendFile(filePath);
  } catch (error) { return next(error); }
}

router.get('/:id/receipts/:imageId', allowRoles('ADMIN', 'COLLECTOR', 'RESIDENT'), requireId, deliverReceipt);
router.get('/:id/receipt', allowRoles('ADMIN', 'COLLECTOR', 'RESIDENT'), requireId, deliverReceipt);

router.get("/:id", allowRoles('ADMIN', 'COLLECTOR', 'RESIDENT'), requireId, async (req, res, next) => {
  try {
    const params = [req.resourceId];
    const conditions = ["ps.id = $1"];
    const viewer = paymentAccess(req, params, conditions);
    const result = await pool.query(`${paymentSelect(viewer)} WHERE ${conditions.join(" AND ")}`, params);
    if (!result.rows[0]) return res.status(404).json({ message: "Payment submission not found." });
    return res.json({ payment: presentPayment(result.rows[0]) });
  } catch (error) { return next(error); }
});

router.post("/:id/review", allowRoles("ADMIN"), requireId, validateBody(reviewSchema), async (req, res, next) => {
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    const source = await client.query('SELECT unit_id FROM payment_submissions WHERE id=$1', [req.resourceId]);
    if (source.rows[0]?.unit_id) await lockUnit(client, source.rows[0].unit_id);
    const locked = await client.query(
      `SELECT ps.*, ps.target_unit_bill_id AS target_bill_id
       FROM payment_submissions ps
       WHERE ps.id = $1 FOR UPDATE OF ps`, [req.resourceId],
    );
    if (!locked.rows[0]) { await client.query("ROLLBACK"); return res.status(404).json({ message: "Payment submission not found." }); }
    if (locked.rows[0].review_status !== "PENDING") { await client.query("ROLLBACK"); return res.status(409).json({ message: "This payment submission was already reviewed." }); }
    const body = req.validatedBody;
    let officialReceiptNo = null;
    if (body.status === "APPROVED") {
      const unitId = locked.rows[0].unit_id;
      if (!unitId) {
        await client.query("ROLLBACK");
        return res.status(409).json({ message: "Payment has no unit to receive credit." });
      }
      const verifiedReferenceNo = body.verifiedReferenceNo || manualReference(body.paymentMethod, req.resourceId);
      const reference = await client.query(
        "SELECT id FROM payment_submissions WHERE review_status = 'APPROVED' AND LOWER(verified_reference_no) = LOWER($1) AND id <> $2",
        [verifiedReferenceNo, req.resourceId],
      );
      if (reference.rows[0]) { await client.query("ROLLBACK"); return res.status(409).json({ message: "That payment reference number was already approved." }); }
      const approved = await client.query(
        `UPDATE payment_submissions SET review_status = 'APPROVED', reviewed_by = $2, reviewed_at = NOW(),
          unit_id = $3, payment_method = $4, verified_amount = $5, verified_reference_no = $6,
          verified_payment_date = $7, remarks = $8 WHERE id = $1 RETURNING official_receipt_no AS "officialReceiptNo"`,
        [req.resourceId, req.user.id, unitId, body.paymentMethod, body.verifiedAmount,
          verifiedReferenceNo, body.verifiedPaymentDate, body.remarks || null],
      );
      officialReceiptNo = approved.rows[0].officialReceiptNo;
      const allocations = await createPaymentAllocations(client, req.resourceId);
      const advanceBalance = await getUnitCreditBalance(client, unitId);
      await writeAuditLog({
        client,
        actorUserId: req.user.id,
        entityName: "PAYMENT_SUBMISSION",
        entityId: req.resourceId,
        action: "APPROVE",
        oldValues: { reviewStatus: "PENDING" },
        newValues: {
          reviewStatus: "APPROVED",
          paymentPurpose: locked.rows[0].payment_purpose, allocations,
          officialReceiptNo,
          paymentMethod: body.paymentMethod,
          verifiedAmount: body.verifiedAmount,
          verifiedReferenceNo,
          verifiedPaymentDate: body.verifiedPaymentDate,
          remarks: body.remarks || null,
          advanceBalance,
        },
      });
    } else {
      await client.query(
        `UPDATE payment_submissions SET review_status = 'REJECTED', reviewed_by = $2, reviewed_at = NOW(), remarks = $3,
          verified_amount = NULL, verified_reference_no = NULL, verified_payment_date = NULL WHERE id = $1`,
        [req.resourceId, req.user.id, body.remarks],
      );
      await writeAuditLog({
        client,
        actorUserId: req.user.id,
        entityName: "PAYMENT_SUBMISSION",
        entityId: req.resourceId,
        action: "REJECT",
        oldValues: { reviewStatus: "PENDING" },
        newValues: { reviewStatus: "REJECTED", remarks: body.remarks },
        });
      }
      const submitter = await client.query(
        "SELECT id FROM users WHERE id = $1 AND role = 'RESIDENT' AND is_active = TRUE",
        [locked.rows[0].submitted_by],
      );
      if (submitter.rows[0]) {
        const approved = body.status === "APPROVED";
        await createUserNotifications(client, [{
          recipientUserId: submitter.rows[0].id,
          type: approved ? "PAYMENT_APPROVED" : "PAYMENT_REJECTED",
          title: approved ? "Payment approved" : "Payment proof needs attention",
          message: approved
            ? `Your payment of PHP ${Number(body.verifiedAmount).toFixed(2)} has been approved.`
            : `Your payment proof was rejected: ${body.remarks}`,
          href: "/resident/payments",
          dedupeKey: `payment-review:${req.resourceId}`,
        }]);
      }
      await regeneratePrescriptiveRecommendations(client);
    await client.query("COMMIT");
    return res.json({ officialReceiptNo, message: body.status === "APPROVED" ? "Payment approved and applied to the SOA." : "Payment proof rejected." });
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    if (error?.code === "23505") return res.status(409).json({ message: "That payment reference number was already approved." });
    return next(error);
  } finally { client?.release(); }
});

router.delete("/:id", allowRoles("ADMIN"), requireId, async (req, res, next) => {
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    const locked = await client.query(
      `SELECT id, review_status, receipt_path, receipt_storage, receipt_cloudinary_public_id
       FROM payment_submissions WHERE id = $1 FOR UPDATE`,
      [req.resourceId],
    );
    if (!locked.rows[0]) {
      await client.query("ROLLBACK");
      return res.status(404).json({ message: "Payment submission not found." });
    }
    if (locked.rows[0].review_status !== "REJECTED") {
      await client.query("ROLLBACK");
      return res.status(409).json({ message: "Only rejected payment submissions can be permanently deleted." });
    }
    const images = await client.query(`SELECT path, storage, cloudinary_public_id AS "publicId"
      FROM payment_receipt_images WHERE payment_submission_id = $1 ORDER BY position`, [req.resourceId]);
    const storedImages = images.rows.length ? images.rows : [{ path: locked.rows[0].receipt_path,
      storage: locked.rows[0].receipt_storage, publicId: locked.rows[0].receipt_cloudinary_public_id }];

    await writeAuditLog({
      client,
      actorUserId: req.user.id,
      entityName: "PAYMENT_SUBMISSION",
      entityId: req.resourceId,
      action: "DELETE",
      oldValues: {
        reviewStatus: locked.rows[0].review_status,
        receiptPath: locked.rows[0].receipt_path,
        receiptStorage: locked.rows[0].receipt_storage,
        receiptCloudinaryPublicId: locked.rows[0].receipt_cloudinary_public_id,
        receiptImageCount: storedImages.length,
      },
      remarks: "Admin permanently deleted a rejected payment proof.",
    });
    await client.query("DELETE FROM payment_submissions WHERE id = $1", [req.resourceId]);
    await client.query("COMMIT");

    await cleanupReceiptImages(storedImages.filter(image => image.storage === 'CLOUDINARY' && image.publicId));
    await Promise.allSettled(storedImages.filter(image => image.storage === 'LOCAL' && image.path)
      .map(image => unlink(path.join(uploadDirectory, path.basename(image.path)))));

    return res.json({ message: "Rejected payment submission permanently deleted." });
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    return next(error);
  } finally { client?.release(); }
});

export default router;
