import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import JSZip from 'jszip';
import PDFDocument from 'pdfkit';
import sharp from 'sharp';
import '../config/db.js';
import { decryptRegistrationProof, prepareRegistrationProof, saveRegistrationProof } from '../services/registrationProofs.js';
import { mockProofScanner, syntheticProof } from './fixtures/registrationProof.js';

test('proofs are content-validated and encrypted, with a private scanner required', async t => {
  const scanner = await mockProofScanner();
  const previous = Object.fromEntries(Object.keys(scanner.configure).map(key => [key, process.env[key]]));
  Object.assign(process.env, scanner.configure);
  t.after(async () => {
    await scanner.close();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const validate = (name, buffer, type = 'DOCUMENT') => prepareRegistrationProof({ originalname: name, buffer }, type);
  const image = await syntheticProof();
  delete process.env.REGISTRATION_PROOF_KEY;
  await assert.rejects(validate('sample.png', image), { status: 503, code: 'REGISTRATION_PROOF_KEY_INVALID' });
  Object.assign(process.env, scanner.configure);
  const approved = await validate('sample.PNG', image, 'ID');
  assert.equal(approved.mime, 'image/png');
  const jpeg = await sharp(image).jpeg().toBuffer();
  for (const extension of ['jpg', 'jpeg', 'jfif']) assert.equal((await validate(`sample.${extension}`, jpeg, 'ID')).mime, 'image/jpeg');
  await assert.rejects(validate('sample.exe', image), { status: 400 });
  await assert.rejects(validate('sample.jpg', image), { status: 400 });
  await assert.rejects(validate('sample.png', Buffer.from('not an image')), { status: 400 });
  await assert.rejects(validate('sample.pdf', Buffer.from('%PDF-invalid'), 'ID'), { status: 400 });

  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<Relationships><Relationship Target="word/document.xml" /></Relationships>');
  zip.file('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>');
  const docx = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  assert.match((await validate('doc.docx', docx)).mime, /wordprocessingml/);
  await assert.rejects(validate('doc.docx', docx, 'ID'), { status: 400 });
  zip.file('word/embeddings/example.bin', 'synthetic attachment');
  await assert.rejects(validate('doc.docx', await zip.generateAsync({ type: 'nodebuffer' })), { status: 400 });
  await assert.rejects(validate('doc.docx', Buffer.from([80, 75, 3, 4, 0, 0])), { status: 400 });

  let row;
  await saveRegistrationProof({ async query(_sql, [request_id, user_id, proof_type, mime_type, iv, auth_tag, ciphertext]) {
    row = { request_id, user_id, proof_type, mime_type, iv, auth_tag, ciphertext };
  } }, 1, 2, approved);
  assert.notDeepEqual(row.ciphertext, approved.bytes);
  assert.deepEqual(decryptRegistrationProof(row), approved.bytes);
  assert.throws(() => decryptRegistrationProof({ ...row, user_id: 3 }), { status: 503 });

  scanner.reply('fixture FOUND');
  await assert.rejects(validate('sample.png', image), { status: 400 });
  scanner.reply('service error');
  await assert.rejects(validate('sample.png', image), { status: 503, code: 'REGISTRATION_CLAMD_UNAVAILABLE' });
  const previousScanSetting = process.env.REGISTRATION_CLAMD_SCAN_ENABLED;
  process.env.REGISTRATION_CLAMD_SCAN_ENABLED = 'false';
  try {
    assert.equal((await validate('sample.png', image)).mime, 'image/png');
    await assert.rejects(validate('sample.png', Buffer.from('invalid image')), { status: 400 });
  } finally {
    if (previousScanSetting === undefined) delete process.env.REGISTRATION_CLAMD_SCAN_ENABLED;
    else process.env.REGISTRATION_CLAMD_SCAN_ENABLED = previousScanSetting;
  }
  scanner.reply('OK');

  await t.test('qpdf validates a real PDF and refuses damaged PDFs', { skip: !process.env.QPDF_PATH }, async () => {
    const doc = new PDFDocument();
    const chunks = [];
    const done = once(doc, 'end');
    doc.on('data', chunk => chunks.push(chunk));
    doc.text('Synthetic supporting document');
    doc.end();
    await done;
    const pdf = Buffer.concat(chunks);
    assert.equal((await validate('sample.pdf', pdf)).mime, 'application/pdf');
    await assert.rejects(validate('sample.pdf', Buffer.from('%PDF-1.7\ninvalid')), { status: 400 });
  });
});
