import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import {
  assessRegistrationProof, extractRegistrationProofFields, mergeRegistrationProofReadings,
} from '../services/registrationProofFields.js';
import { createRegistrationProofOcr } from '../services/registrationProofOcr.js';

function spans(...lines) {
  return lines.map((line, index) => {
    const [text, score = 0.98] = Array.isArray(line) ? line : [line];
    const y = index * 32;
    return { text, score, polygon: [[5, y], [660, y], [660, y + 24], [5, y + 24]] };
  });
}

function cardSpans(...lines) {
  return lines.map(([text, x, y, width, height = 18, score = 0.98]) => ({
    text, score, polygon: [[x, y], [x + width, y], [x + width, y + height], [x, y + height]],
  }));
}

test('reads both sides of a PhilID without mixing neighboring rows or reading the back barcode as the card number', () => {
  const front = cardSpans(
    ['Pambansang Pagkakakilanlan', 100, 25, 235],
    ['Philippine Identification Card', 126, 45, 195],
    ['0001-0002-0003-0004', 15, 74, 152],
    ['Apelyido/Last Name', 192, 80, 105],
    ['SANTOS', 191, 98, 70],
    ['Mga Pangalan/Given Names', 191, 117, 157],
    ['MARA', 193, 134, 60],
    ['Gitnang Apelyido/Middle Name', 192, 156, 158],
    ['PILAR', 193, 174, 62],
    ['Petsa ng Kapanganakan/Date of Birth', 191, 194, 181],
    ['JANUARY 05, 1992', 192, 211, 125],
    ['Tirahan/Address', 25, 229, 90],
    ['12 FIXTURE STREET, SAMPLE', 25, 247, 210],
    ['CITY, METRO MANILA', 25, 266, 150],
  );
  const back = cardSpans(
    ['Araw ng pagkakaloob/Date of ne', 500, 80, 150],
    ['14 JUNE 2019', 500, 98, 80],
    ['Lugar ng Kapanganakan/Place of Birth', 500, 156, 200],
    ['QUEZON CITY', 500, 174, 130],
    ['008812340099', 750, 247, 125],
  );
  const read = image => mergeRegistrationProofReadings(assessRegistrationProof(image, 'ID'));
  assert.deepEqual(read([...front, ...back]), {
    printedName: 'MARA PILAR SANTOS', idType: 'Philippine Identification Card', idNumber: '0001-0002-0003-0004',
    birthDate: 'JANUARY 05, 1992', address: '12 FIXTURE STREET, SAMPLE CITY, METRO MANILA',
    issuingAuthority: null, issueDate: '14 JUNE 2019', expiryDate: null,
  });
  assert.equal(read(front).issueDate, null);
  assert.equal(read(back).issueDate, '14 JUNE 2019');
  assert.equal(read(back).idNumber, null);
  assert.equal(read(back).birthDate, null);
  assert.equal(read([...front, ...cardSpans(['0041-0042-0043-0044', 18, 298, 150])]).idNumber, null);
});

test('reads an unlabeled Barangay ID number, paired dates and a wrapped address from the card layout', () => {
  const reading = assessRegistrationProof(cardSpans(
    ['REPUBLIC OF THE PHILIPPINES', 140, 18, 300],
    ['BARANGAY SAMPLE', 180, 46, 190],
    ['CITY OF MARIKINA', 200, 73, 135],
    ['NAME:', 210, 103, 72],
    ['MARA PILAR SANTOS', 210, 126, 260],
    ['ADDRESS', 210, 155, 85], ['12 FIXTURE EXT', 345, 155, 180],
    ['BRGY. SAMPLE, MARIKINA', 345, 178, 180],
    ['DATE OF BIRTH', 210, 205, 107], ['FEBRUARY 11,2005', 345, 205, 145],
    ['DATE ISSUED', 210, 232, 96], ['OCTOBER 17, 2025', 345, 232, 144],
    ['VALID UNTIL', 210, 258, 90], ['OCTOBER 17, 2026', 345, 258, 144],
    ['SAMPLE2025-0789', 40, 300, 150],
  ), 'ID');
  assert.deepEqual(mergeRegistrationProofReadings(reading), {
    printedName: 'MARA PILAR SANTOS', idType: 'Barangay ID', idNumber: 'SAMPLE2025-0789',
    birthDate: 'FEBRUARY 11,2005', address: '12 FIXTURE EXT BRGY. SAMPLE, MARIKINA',
    issuingAuthority: 'BARANGAY SAMPLE', issueDate: 'OCTOBER 17, 2025', expiryDate: 'OCTOBER 17, 2026',
  });
});

test('selects the taxpayer number and never substitutes a BIR control number', () => {
  const image = cardSpans(
    ['BUREAU OF INTERNAL REVENUE', 120, 18, 196],
    ['LAST NAME', 114, 45, 75], ['SANTOS', 114, 63, 65],
    ['GIVEN NAME', 114, 83, 90], ['MARA', 114, 101, 60],
    ['MIDDLE NAME', 114, 121, 93], ['PILAR', 114, 140, 70],
    ['DATE OF BIRTH', 114, 160, 90], ['30-OCT-2000', 114, 179, 90],
    ['ADD: 12 FIXTURE ST.', 114, 200, 145], ['NORTH COTABATO', 123, 219, 139],
    ['TAXPAYER IDENTIFICATION NUMBER', 22, 249, 210],
    ['DIGITAL TIN ID CONTROL NUMBER', 246, 249, 190],
    ['CN90A123456789000', 246, 269, 165],
  );
  const read = boxes => mergeRegistrationProofReadings(assessRegistrationProof(boxes, 'ID'));
  assert.deepEqual(read([...image, ...cardSpans(['123-456-789', 22, 269, 105])]), {
    printedName: 'MARA PILAR SANTOS', idType: 'TIN ID', idNumber: '123-456-789',
    birthDate: '30-OCT-2000', address: '12 FIXTURE ST. NORTH COTABATO',
    issuingAuthority: 'BUREAU OF INTERNAL REVENUE', issueDate: null, expiryDate: null,
  });
  assert.equal(read(image).idNumber, null);
  assert.equal(read(image.slice(0, -1).concat(cardSpans(['999-111-876', 246, 269, 165]))).idNumber, null);
});

test('recognizes the school layout and leaves an unlabeled date and missing student number unavailable', () => {
  const reading = assessRegistrationProof(cardSpans(
    ['NEGROSORIENTALSTATEUNIVERST', 110, 55, 260],
    ['MARA P. SANTOS', 118, 370, 230],
    ['Bachelor of Arts in Communication', 120, 399, 264, 24],
    ['August 5, 2003', 150, 424, 160],
  ), 'ID');
  const fields = mergeRegistrationProofReadings(reading);
  assert.equal(fields.idType, 'School ID');
  assert.equal(fields.issuingAuthority, 'Negros Oriental State University');
  assert.equal(fields.printedName, 'MARA P. SANTOS');
  assert.equal(fields.idNumber, null);
  assert.equal(fields.birthDate, null);
});

test('extracts only labeled ID details, including split names and a following-line value', () => {
  const reading = assessRegistrationProof(spans('Philippine Passport',
    'Last Name', 'Santos', 'First Name: Mara', 'Middle Name: Pilar',
    'Passport No.: Z0000441', 'Birth Date: 03 February 1992',
    'Address: 12 Fixture Lane', 'Issued by: Sample Authority',
    'Issue Date: 2024-02-29', 'Expiry: 2034-02-30', 'Ignore this unrelated line',
  ), 'ID');
  assert.deepEqual(mergeRegistrationProofReadings(reading), {
    printedName: 'Mara Pilar Santos', idType: 'Philippine Passport', idNumber: 'Z0000441',
    birthDate: '03 February 1992', address: '12 Fixture Lane', issuingAuthority: 'Sample Authority',
    issueDate: '2024-02-29', expiryDate: null,
  });
});

test('reads lease fields and leaves an ambiguous tenant or missing authorization details unavailable', () => {
  const lease = assessRegistrationProof(spans('Contract of Lease', 'Tenant: Mara Santos',
    'Unit Number: 305-B', 'Property address: 12 Fixture Lane', 'Signed on: May 1, 2026',
    'Lease start date: 2026-05-02', 'Lease end date: 01/05/2027'), 'DOCUMENT');
  assert.deepEqual(mergeRegistrationProofReadings(lease), {
    documentType: 'Contract of Lease', namedResident: 'Mara Santos', unitNumber: '305-B',
    propertyAddress: '12 Fixture Lane', documentDate: 'May 1, 2026',
    occupancyStartDate: '2026-05-02', occupancyEndDate: '01/05/2027',
  });
  const authorization = assessRegistrationProof(spans('Authorization Letter',
    'Authorized Resident: Mara Santos', 'Authorized Resident: Juan Cruz', 'Unit:', 'Property Address: 12 Fixture Lane'),
  'DOCUMENT');
  const fields = mergeRegistrationProofReadings(authorization);
  assert.equal(fields.documentType, 'Authorization Letter');
  assert.equal(fields.namedResident, null);
  assert.equal(fields.unitNumber, null);
  assert.equal(fields.documentDate, null);
  assert.equal(fields.propertyAddress, '12 Fixture Lane');
});

test('two reliable conflicting readings stay unavailable and weak values are withheld', () => {
  const first = assessRegistrationProof(spans('Name: Mara Santos', 'ID Number: Z0000441', ['Address: 12 Fixture Lane', 0.4]), 'ID');
  const retry = assessRegistrationProof(spans('Name: Juan Santos', 'ID Number: Z0000441', 'Issue Date: 2024-05-02'), 'ID');
  const fields = mergeRegistrationProofReadings(first, retry, 0.9);
  assert.equal(fields.printedName, null);
  assert.equal(fields.idNumber, 'Z0000441');
  assert.equal(fields.address, null);
  assert.equal(fields.issueDate, '2024-05-02');
});

test('an image needs a second pass only when the first is weak or missing key details', async () => {
  const image = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#b8e4d2' } }).png().toBuffer();
  let passes = 0;
  const readable = await extractRegistrationProofFields(image, 'ID', {
    recognize: async () => {
      passes++;
      return spans('Name: Mara Santos', 'ID Number: Z0000441');
    },
  });
  assert.equal(passes, 1);
  assert.equal(readable.printedName, 'Mara Santos');
  assert.equal(readable.expiryDate, null);
  passes = 0;
  const unreadable = await extractRegistrationProofFields(image, 'DOCUMENT', {
    recognize: async () => { passes++; return []; },
  });
  assert.equal(passes, 2);
  assert.ok(Object.values(unreadable).every(value => value === null));
});

const proof = (requestId, mimeType = 'image/png') => ({
  request_id: requestId, revision: 'revision-' + requestId, mime_type: mimeType, proof_type: 'ID',
});

test('shares an in-flight job, limits other requests, and discards a result after a decision', async () => {
  const proofs = new Map([['1', proof('1')], ['2', proof('2')], ['3', proof('3', 'application/pdf')]]);
  const readStarted = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const decrypted = Buffer.from('synthetic image');
  let calls = 0;
  const ocr = createRegistrationProofOcr({
    findProof: async id => proofs.get(id),
    decrypt: () => decrypted,
    extract: async () => {
      calls++;
      readStarted.resolve();
      await resume.promise;
      return { printedName: 'Mara Santos' };
    },
  });
  const first = ocr.read('1');
  await readStarted.promise;
  const second = ocr.read('1');
  const both = Promise.allSettled([first, second]);
  await assert.rejects(ocr.read('2'), { status: 429 });
  await assert.rejects(ocr.read('3'), { status: 415 });
  ocr.forget('1');
  proofs.delete('1');
  resume.resolve();
  const results = await both;
  assert.ok(results.every(result => result.status === 'rejected' && result.reason.status === 404));
  assert.equal(calls, 1);
  assert.ok(decrypted.every(byte => byte === 0));
});

test('keeps a bounded cache, expires entries, retries errors, and rechecks eligibility before serving', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const proofs = new Map([['1', proof('1')], ['2', proof('2')]]);
  let calls = 0;
  const ocr = createRegistrationProofOcr({
    ttlMs: 50, maxResults: 1, findProof: async id => proofs.get(id), decrypt: () => Buffer.alloc(4),
    extract: async () => {
      if (++calls === 1) throw Object.assign(new Error('private worker details'), { code: 'OCR_TIMEOUT' });
      return { printedName: 'Mara Santos' };
    },
  });
  await assert.rejects(ocr.read('1'), error => error.status === 503 && !error.message.includes('private worker'));
  assert.deepEqual(await ocr.read('1'), { proofType: 'ID', fields: { printedName: 'Mara Santos' } });
  await ocr.read('1');
  assert.equal(calls, 2);
  await ocr.read('2');
  await ocr.read('1');
  assert.equal(calls, 4);
  t.mock.timers.tick(51);
  await ocr.read('1');
  assert.equal(calls, 5);
  proofs.delete('1');
  await assert.rejects(ocr.read('1'), { status: 404 });
  ocr.forget('1');
});
