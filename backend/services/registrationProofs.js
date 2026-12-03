import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import JSZip from 'jszip';
import { SaxesParser } from 'saxes';
import sharp from 'sharp';
import { runQpdf } from './soa.js';

export const MAX_PROOF_BYTES = 5 * 1024 * 1024;
export const PROOF_EXTENSIONS = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
};
const imageExtensions = new Map([['.jpg', 'jpeg'], ['.jpeg', 'jpeg'], ['.jfif', 'jpeg'], ['.png', 'png']]);
const invalid = message => Object.assign(new Error(message), { status: 400 });
const unavailable = code => Object.assign(new Error('Proof verification is temporarily unavailable. Please try again.'), { status: 503, code });
const activePdfKeys = new Set(['/JS', '/JavaScript', '/Launch', '/EmbeddedFiles', '/RichMedia', '/XFA', '/SubmitForm', '/ImportData', '/GoToR', '/GoToE']);

function proofKey() {
  const key = process.env.REGISTRATION_PROOF_KEY;
  if (!/^[0-9a-f]{64}$/i.test(key ?? '')) throw unavailable('REGISTRATION_PROOF_KEY_INVALID');
  return Buffer.from(key, 'hex');
}

function scanProof(buffer) {
  const host = process.env.REGISTRATION_CLAMD_HOST?.trim() || '127.0.0.1';
  const port = Number(process.env.REGISTRATION_CLAMD_PORT || 3310);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw unavailable('REGISTRATION_CLAMD_PORT_INVALID');
  const scannerUnavailable = () => unavailable('REGISTRATION_CLAMD_UNAVAILABLE');
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host, port });
    const timer = setTimeout(() => finish(scannerUnavailable()), 15000);
    let reply = '';
    function finish(error) {
      clearTimeout(timer);
      socket.destroy();
      if (error) reject(error);
      else resolve();
    }
    socket.once('connect', () => {
      const size = Buffer.alloc(4);
      size.writeUInt32BE(buffer.length);
      socket.write('zINSTREAM\0');
      socket.write(size);
      socket.write(buffer);
      socket.write(Buffer.alloc(4));
    });
    socket.on('data', chunk => {
      reply += chunk.toString('utf8');
      if (reply.length > 1024) finish(scannerUnavailable());
      else if (reply.includes('\0')) {
        if (reply === 'stream: OK\0') finish();
        else if (reply.endsWith(' FOUND\0')) finish(invalid('The file failed the safety check. Choose another file.'));
        else finish(scannerUnavailable());
      }
    });
    socket.once('error', () => finish(scannerUnavailable()));
    socket.once('close', () => finish(scannerUnavailable()));
  });
}

async function validatePdf(buffer) {
  const directory = await mkdtemp(join(tmpdir(), 'residens-proof-'));
  const path = join(directory, 'proof.pdf');
  try {
    await writeFile(path, buffer, { mode: 0o600, flag: 'wx' });
    await runQpdf(['--check', path], { maxBytes: 65536 });
    const metadata = JSON.parse((await runQpdf([
      '--json', '--json-key=encrypt', '--json-key=pages', '--json-key=qpdf', '--json-stream-data=none', path,
    ], { maxBytes: 4 * 1024 * 1024 })).toString());
    if (metadata.encrypt?.encrypted !== false || !metadata.pages?.length) throw invalid('Choose a readable PDF without a password.');
    const objects = [metadata.qpdf];
    while (objects.length) {
      const object = objects.pop();
      if (!object || typeof object !== 'object') continue;
      for (const [key, value] of Object.entries(object)) {
        if (activePdfKeys.has(key) || (key === '/S' && activePdfKeys.has(value))) {
          throw invalid('Choose a PDF without scripts, embedded files, or interactive actions.');
        }
        if (value && typeof value === 'object') objects.push(value);
      }
    }
  } catch (error) {
    if (error.message === 'PDF_ENCRYPTION_UNAVAILABLE') throw unavailable();
    if (error.status) throw error;
    throw invalid('Choose a readable PDF without a password.');
  } finally {
    await rm(path, { force: true });
    await rmdir(directory);
  }
}

function readDocxXml(entry, limit) {
  if (!entry || entry.dir) throw new Error('Missing document part');
  return new Promise((resolve, reject) => {
    const stream = entry.nodeStream('nodebuffer');
    const chunks = [];
    let size = 0;
    stream.on('data', chunk => {
      size += chunk.length;
      if (size > limit) {
        stream.destroy();
        reject(new Error('Document part too large'));
      } else chunks.push(chunk);
    });
    stream.once('error', reject);
    stream.once('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

function parseDocxXml(xml, visit) {
  const parser = new SaxesParser({ xmlns: true });
  parser.on('doctype', () => { throw new Error('Unexpected declaration'); });
  parser.on('opentag', visit);
  parser.write(xml).close();
}

async function validateDocx(buffer) {
  try {
    const zip = await JSZip.loadAsync(buffer);
    const entries = Object.values(zip.files).filter(entry => !entry.dir);
    if (entries.length > 256 || entries.some(entry => entry.unsafeOriginalName !== entry.name ||
      !/^[\w./[\] -]+$/u.test(entry.name) || /(?:vbaProject|ActiveX|embeddings|macros)/i.test(entry.name))) {
      throw new Error('Unexpected document part');
    }
    const parts = entries.filter(entry => entry.name.endsWith('.rels'));
    if (parts.length > 32 || !zip.file('_rels/.rels')) throw new Error('Missing document relationships');

    let wordDocument = false;
    parseDocxXml(await readDocxXml(zip.file('[Content_Types].xml'), 65536), tag => {
      if (tag.local === 'Override' && tag.attributes.PartName?.value === '/word/document.xml') {
        wordDocument = tag.attributes.ContentType?.value === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
      }
    });
    let documentRoot = false;
    parseDocxXml(await readDocxXml(zip.file('word/document.xml'), 8 * 1024 * 1024), tag => {
      if (tag.local === 'document' && [
        'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
        'http://purl.oclc.org/ooxml/wordprocessingml/main',
      ].includes(tag.uri)) documentRoot = true;
    });
    for (const part of parts) {
      parseDocxXml(await readDocxXml(part, 65536), tag => {
        if (tag.attributes.TargetMode?.value.toLowerCase() === 'external') throw new Error('External relationships are unsupported');
      });
    }
    if (!wordDocument || !documentRoot) throw new Error('Unrecognized Word document');
  } catch {
    throw invalid('Choose a readable Word DOCX without macros, embedded files, or external links.');
  }
}

export function quarantineRegistrationProof(file, proofType) {
  if (!file?.buffer?.length || file.buffer.length > MAX_PROOF_BYTES) throw invalid('Choose one proof file up to 5 MiB.');
  const extension = extname(file.originalname).toLowerCase();
  const format = imageExtensions.get(extension);
  const document = proofType === 'DOCUMENT';
  const buffer = file.buffer;
  const imageMatches = format === 'png'
    ? buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    : format === 'jpeg' && buffer.subarray(0, 3).equals(Buffer.from([255, 216, 255]));
  const isPdf = document && extension === '.pdf' && buffer.subarray(0, 5).toString() === '%PDF-';
  const isDocx = document && extension === '.docx' && buffer.subarray(0, 4).equals(Buffer.from([80, 75, 3, 4]));
  if (!imageMatches && !isPdf && !isDocx) throw invalid('Choose a valid file in an accepted format for this proof type.');
  const mime = imageMatches ? `image/${format}` : isPdf ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  return { bytes: buffer, mime, proofType };
}

export async function prepareRegistrationProof(file, proofType) {
  const proof = quarantineRegistrationProof(file, proofType);
  const { bytes: buffer, mime } = proof;
  proofKey().fill(0);
  if (process.env.REGISTRATION_CLAMD_SCAN_ENABLED !== 'false') await scanProof(buffer);
  if (mime === 'application/pdf') {
    await validatePdf(buffer);
    return proof;
  }
  if (PROOF_EXTENSIONS[mime] === 'docx') {
    await validateDocx(buffer);
    return proof;
  }
  const format = mime.slice('image/'.length);
  try {
    const image = sharp(buffer, { limitInputPixels: 20000000, failOn: 'warning' });
    if ((await image.metadata()).format !== format) throw new Error('Incorrect image format');
    const bytes = await image.rotate().toFormat(format).toBuffer();
    if (bytes.length > MAX_PROOF_BYTES) throw invalid('Use a smaller proof image.');
    return { ...proof, bytes };
  } catch (error) {
    if (error.status) throw error;
    throw invalid('Choose a readable JPG, JPEG, JFIF, or PNG with the correct extension.');
  }
}

function associatedData(requestId, userId, proofType, mime) {
  return Buffer.from(JSON.stringify(['registration-proof-v1', String(requestId), String(userId), proofType, mime]));
}

export async function saveRegistrationProof(client, requestId, userId, { bytes, proofType, mime }) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', proofKey(), iv);
  cipher.setAAD(associatedData(requestId, userId, proofType, mime));
  const encrypted = Buffer.concat([cipher.update(bytes), cipher.final()]);
  await client.query(`INSERT INTO resident_registration_proofs (request_id,user_id,proof_type,mime_type,iv,auth_tag,ciphertext)
    VALUES ($1,$2,$3,$4,$5,$6,$7)
    ON CONFLICT (request_id) DO UPDATE SET mime_type=EXCLUDED.mime_type, iv=EXCLUDED.iv,
      auth_tag=EXCLUDED.auth_tag, ciphertext=EXCLUDED.ciphertext`, [requestId, userId, proofType, mime, iv, cipher.getAuthTag(), encrypted]);
}

export function decryptRegistrationProof(proof) {
  const key = proofKey();
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, proof.iv);
    decipher.setAAD(associatedData(proof.request_id, proof.user_id, proof.proof_type, proof.mime_type));
    decipher.setAuthTag(proof.auth_tag);
    return Buffer.concat([decipher.update(proof.ciphertext), decipher.final()]);
  } catch {
    throw unavailable('REGISTRATION_PROOF_DECRYPT_FAILED');
  }
}
