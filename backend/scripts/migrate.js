import { access, readFile, readdir } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const migrationDirectory = new URL('../database/migrations/', import.meta.url);
const soaEmailMerge = '049_merge_soa_email_deliveries.sql';
const soaExportRateMerge = '050_merge_soa_export_rate_events.sql';
const tableMerges = [soaEmailMerge, soaExportRateMerge, '051_merge_analytics_import_workbooks.sql'];
const readMigration = filename => readFile(new URL(filename, migrationDirectory), 'utf8');

function applyMigrations(...filenames) {
  return async database => {
    for (const filename of filenames) {
      await database.query(await readMigration(filename));
      console.log(`Applied ${filename}`);
    }
  };
}

async function initializeDatabase(database) {
  const schema = await readFile(new URL('../database/schema.sql', import.meta.url), 'utf8');
  await database.query(schema);
  const filenames = (await readdir(migrationDirectory))
    .filter(filename => /^\d{3}_.+\.sql$/.test(filename))
    .sort();
  await applyMigrations(...filenames)(database);
  const { seedPhilippinesCalendar } = await import('../services/forecastCalendar.js');
  await seedPhilippinesCalendar(database);
}

async function withPooledClient(database, work) {
  const client = await database.connect();
  try {
    return await work(client);
  } finally {
    client.release();
  }
}

async function withDirectClient(database, work, { useUnpooledUrl = false } = {}) {
  const connection = (useUnpooledUrl && process.env.DATABASE_URL_UNPOOLED) || process.env.DATABASE_URL;
  const url = connection ? new URL(connection) : null;
  if (url) url.hostname = url.hostname.replace('-pooler.', '.');
  const client = new pg.Client(url ? {
    connectionString: url.toString(),
    ...(process.env.DB_SSL === 'true' ? { ssl: { rejectUnauthorized: false } } : {}),
    connectionTimeoutMillis: 10000,
  } : database.options);
  try {
    await client.connect();
    return await work(client);
  } finally {
    await client.end();
  }
}

async function transaction(client, work, { limitLockWait = false } = {}) {
  await client.query('BEGIN');
  try {
    if (limitLockWait) await client.query("SET LOCAL lock_timeout='5s'");
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

async function protectExistingRows(client, table, ignoredColumn, work) {
  await client.query(`LOCK TABLE public.${table} IN ACCESS EXCLUSIVE MODE`);
  const fingerprintSql = `SELECT md5(COALESCE(jsonb_agg(to_jsonb(record)-$1::text ORDER BY id)::text,'[]')) AS value
    FROM public.${table} record`;
  const before = (await client.query(fingerprintSql, [ignoredColumn])).rows[0].value;
  await work();
  const after = (await client.query(fingerprintSql, [ignoredColumn])).rows[0].value;
  if (before !== after) throw new Error(`Existing ${table} records changed unexpectedly. The migration was rolled back.`);
}

function migrateRegistration(database, flags, direct) {
  return direct(database, client => transaction(client, async () => {
    await client.query(await readMigration('039_registration_email_otp.sql'));
  }));
}

function migrateAudit(database, flags, direct) {
  return direct(database, client => transaction(client,
    () => protectExistingRows(client, 'audit_logs', 'context', async () => {
      await client.query(await readMigration('042_detailed_audit_logs.sql'));
    }), { limitLockWait: true }));
}

async function migratePaymentReferences(database, flags, direct) {
  const counts = await direct(database, client => transaction(client, async () => {
    await protectExistingRows(client, 'payment_submissions', 'official_receipt_no', async () => {
      await client.query(await readMigration('040_payment_official_receipts.sql'));
      await client.query(await readMigration('041_payment_reference_format.sql'));
    });
    const { rows: [row] } = await client.query(`SELECT COUNT(*) FILTER(WHERE review_status='APPROVED')::int AS approved,
      COUNT(official_receipt_no)::int AS receipts, COUNT(DISTINCT official_receipt_no)::int AS unique_receipts,
      COUNT(*) FILTER(WHERE official_receipt_no IS DISTINCT FROM
        CASE WHEN review_status='APPROVED' THEN 'REF-' || LPAD(id::text,GREATEST(7,LENGTH(id::text)),'0') ELSE NULL END)::int AS invalid
      FROM public.payment_submissions`);
    if (row.approved !== row.receipts || row.receipts !== row.unique_receipts || row.invalid) {
      throw new Error('Reference numbering validation failed.');
    }
    return row;
  }, { limitLockWait: true }));
  console.log('Payment REF numbers verified:', counts);
}

function migrateSoaExports(database) {
  return withPooledClient(database, async client => {
    await transaction(client, async () => {
      await client.query(await readMigration('043_protected_soa_exports.sql'));
    }, { limitLockWait: true });
    try {
      await client.query(await readMigration(soaExportRateMerge));
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    }
  });
}

function migrateWebPush(database) {
  return withPooledClient(database, client => transaction(client, async () => {
    await client.query(await readMigration('044_web_push.sql'));
  }, { limitLockWait: true }));
}

async function migrateReceiptImages(database) {
  await database.query(await readMigration('045_receipt_images.sql'));
  const { rows: [counts] } = await database.query(`SELECT COUNT(DISTINCT payment_submission_id)::int AS payments,
    COUNT(*)::int AS images FROM payment_receipt_images`);
  console.log('Receipt image storage is ready:', counts);
}

function migratePaymentLedger(database, [mode], direct) {
  return direct(database, async client => {
    const sql = await readMigration('033_category_payment_ledger.sql');
    const validation = mode === '--check';
    const statement = validation ? sql.replace(/COMMIT;\s*$/, 'ROLLBACK;') : sql;
    if (validation && statement === sql) throw new Error('Could not find the final COMMIT for the rollback check.');
    try {
      await client.query(statement);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    }
    console.log(validation ? 'Payment migration validated and rolled back.' : 'Category payment policy activated.');
  }, { useUnpooledUrl: true });
}

async function fileExists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function migrateLocalReceipts(database, [mode]) {
  const { destroyReceipt, uploadReceipt } = await import('../services/receipts.js');
  const dryRun = mode === '--dry-run';
  const uploadDirectory = fileURLToPath(new URL('../uploads/payment-proofs/', import.meta.url));
  const imagesTable = (await database.query("SELECT to_regclass('public.payment_receipt_images') AS name")).rows[0].name;
  const { rows: receipts } = await database.query(`SELECT id, receipt_path AS "receiptPath"
    FROM payment_submissions WHERE entry_type='RECEIPT_UPLOAD' AND receipt_storage='LOCAL' ORDER BY id`);
  let migrated = 0;
  let missing = 0;
  let failed = 0;

  for (const receipt of receipts) {
    const filePath = join(uploadDirectory, basename(receipt.receiptPath || ''));
    if (!receipt.receiptPath || !await fileExists(filePath)) {
      missing += 1;
      console.warn(`Payment ${receipt.id}: local receipt file is missing (${receipt.receiptPath || 'no path'}).`);
      continue;
    }

    if (dryRun) {
      console.log(`Payment ${receipt.id}: ready to migrate ${basename(filePath)}.`);
      continue;
    }

    let uploaded;
    try {
      uploaded = await uploadReceipt(await readFile(filePath));
      const updated = await withPooledClient(database, client => transaction(client, async () => {
        const { rows } = await client.query(`UPDATE payment_submissions
          SET receipt_storage='CLOUDINARY',receipt_cloudinary_public_id=$2,receipt_path=$2
          WHERE id=$1 AND entry_type='RECEIPT_UPLOAD' AND receipt_storage='LOCAL' RETURNING id`,
        [receipt.id, uploaded.publicId]);
        if (!rows[0]) return false;
        if (imagesTable) await client.query(`UPDATE payment_receipt_images
          SET storage='CLOUDINARY',cloudinary_public_id=$2,path=$2
          WHERE payment_submission_id=$1 AND position=1`, [receipt.id, uploaded.publicId]);
        return true;
      }));
      if (!updated) {
        await destroyReceipt(uploaded.publicId);
        console.warn(`Payment ${receipt.id}: skipped because it was changed while migrating.`);
        continue;
      }
      migrated += 1;
      console.log(`Payment ${receipt.id}: migrated to Cloudinary.`);
    } catch (error) {
      failed += 1;
      if (uploaded?.publicId) await destroyReceipt(uploaded.publicId).catch(() => {});
      console.error(`Payment ${receipt.id}: migration failed: ${error.message}`);
    }
  }

  console.log(`Migration complete. Migrated: ${migrated}; missing: ${missing}; failed: ${failed}; dry run: ${dryRun}.`);
  return missing || failed ? 1 : 0;
}

const tasks = new Map([
  ['db:init', initializeDatabase],
  ['accounts:migrate-limits', applyMigrations('038_expand_account_names.sql')],
  ['accounts:migrate-registration', migrateRegistration],
  ['accounts:migrate-registration-requests', applyMigrations('052_resident_registration_requests.sql')],
  ['accounts:migrate-super-admin', applyMigrations('053_super_admin_role.sql')],
  ['accounts:migrate-resident-invitations', applyMigrations('054_resident_registration_invitations.sql')],
  ['accounts:migrate-registration-proofs', applyMigrations('055_resident_registration_proofs.sql', '056_registration_proof_scan_queue.sql')],
  ['accounts:migrate-login', applyMigrations('048_login_verification.sql')],
  ['audit:migrate', migrateAudit],
  ['payments:migrate', migratePaymentLedger],
  ['payments:migrate-receipts', migratePaymentReferences],
  ['receipts:migrate-cloudinary', migrateLocalReceipts],
  ['receipts:migrate-images', migrateReceiptImages],
  ['receipts:migrate-ocr', applyMigrations('047_background_receipt_ocr.sql')],
  ['notifications:migrate', migrateWebPush],
  ['soa-exports:migrate', migrateSoaExports],
  ['soa-names:migrate', applyMigrations('046_unit_soa_resident_names.sql')],
  ['occupancy:migrate', applyMigrations('057_unit_occupancy_history.sql', '058_occupancy_event_details.sql')],
  ['forecast:migrate', async database => {
    await applyMigrations('059_forecast_input_data.sql', '060_forecast_factor_evaluation.sql',
      '061_academic_break_ranges.sql', '062_forecast_calendar_removals.sql')(database);
    const { seedPhilippinesCalendar } = await import('../services/forecastCalendar.js');
    await seedPhilippinesCalendar(database);
  }],
  ['forecast:rollback', async database => {
    for (const filename of ['062_forecast_calendar_removals.sql', '061_academic_break_ranges.sql',
      '060_forecast_factor_evaluation.sql', '059_forecast_input_data.sql']) {
      await database.query(await readFile(new URL('../database/rollback/' + filename, import.meta.url), 'utf8'));
      console.log('Archived ' + filename);
    }
  }],
  ['occupancy:rollback', async database => {
    await database.query(await readFile(new URL('../database/rollback/058_occupancy_event_details.sql', import.meta.url), 'utf8'));
    console.log('Rolled back 058_occupancy_event_details.sql and retained occupancy event metadata for re-upgrade.');
  }],
  ['soa-emails:migrate', applyMigrations(soaEmailMerge)],
  ['db:migrate-table-merges', applyMigrations(...tableMerges)],
]);

function migrationTask(target, flags) {
  const run = tasks.get(target);
  if (!run) throw new Error('Choose a migration target. Run with --help for the list.');
  if (target === 'payments:migrate') {
    if (flags.length !== 1 || !['--check', '--activate'].includes(flags[0])) {
      throw new Error('Use exactly one of --check (rolled back) or --activate.');
    }
  } else if (flags.length && (target !== 'receipts:migrate-cloudinary' || flags.length !== 1 || flags[0] !== '--dry-run')) {
    throw new Error(`Unsupported options for ${target}.`);
  }
  return run;
}

export async function runMigration(target, database, flags = [], direct = withDirectClient) {
  return migrationTask(target, flags)(database, flags, direct);
}

async function main([target, ...flags]) {
  if (target === '--help' || target === '-h' || (tasks.has(target) && flags.length === 1 && flags[0] === '--help')) {
    console.log('Usage: node scripts/migrate.js <npm-command> [--check | --activate | --dry-run]');
    for (const name of tasks.keys()) console.log(`  ${name}`);
    return;
  }

  let database;
  try {
    migrationTask(target, flags);
    if (['db:init', 'receipts:migrate-images', 'receipts:migrate-ocr', 'soa-names:migrate'].includes(target)) {
      await import('dotenv/config');
    }
    ({ default: database } = await import('../config/db.js'));
    const result = await runMigration(target, database, flags);
    if (result === 1) process.exitCode = 1;
    else console.log(`Completed ${target}.`);
  } catch (error) {
    console.error(`${target || 'Migration'} failed: ${error.message}`);
    process.exitCode = 1;
  } finally {
    await database?.end();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main(process.argv.slice(2));
}
