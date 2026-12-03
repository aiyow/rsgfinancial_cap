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

const readReferenceCard = (...lines) => mergeRegistrationProofReadings(assessRegistrationProof(cardSpans(...lines), 'ID'));

test('uses bilingual passport labels and a checksum-checked fallback for the passport number', () => {
  const passport = [
    ['REPUBLIKA NG PILIPINAS / REPUBLIC OF THE PHILIPPINES', 32, 12, 528],
    ['PASAPORTE / PASSPORT', 54, 46, 175],
    ['Apelyido / Surname', 210, 73, 120], ['TEST CASTRO', 210, 92, 130],
    ['Pangalan / Given Names', 210, 112, 150], ['MIRA', 210, 131, 60],
    ['Panggitnang Apelyido / Middle Name', 210, 150, 203], ['EXAMPLE', 210, 169, 80],
    ['Petsa ng Pagkakaloob / Date of Issue', 210, 195, 230], ['15 MAY 2024', 210, 214, 90],
    ['Petsa ng Pagkawala ng Bisa / Valid Until', 210, 234, 236], ['14 MAY 2034', 210, 253, 90],
  ];
  const mrzTop = 'P<PHLTEST<CASTRO<<MIRA'.padEnd(44, '<');
  const mrzTail = 'PHL9603150F3405140' + '<'.repeat(14) + '00';
  assert.deepEqual(readReferenceCard(...passport, ['Pasaporte Blg. / Passport No. P1234567B', 375, 45, 230]), {
    printedName: 'MIRA EXAMPLE TEST CASTRO', idType: 'Philippine Passport', idNumber: 'P1234567B', birthDate: null,
    address: null, issuingAuthority: null, issueDate: '15 MAY 2024', expiryDate: '14 MAY 2034',
  });
  const numberFromMrz = check => ['P1234567B' + check + mrzTail, 35, 353, 530, 20];
  const top = [mrzTop, 35, 320, 530, 20];
  assert.equal(readReferenceCard(...passport, top, numberFromMrz(2)).idNumber, 'P1234567B');
  assert.equal(readReferenceCard(...passport, top, numberFromMrz(6)).idNumber, null);
  assert.equal(readReferenceCard(...passport, top, numberFromMrz(2), ['Passport No. Z0000441', 375, 47, 190]).idNumber, null);
});

test('reads a UMID CRN, split names, inline birth date and wrapped address', () => {
  const fields = readReferenceCard(
    ['Unified Multi-Purpose ID', 190, 30, 160], ['CRN - 0001-0002345-6', 256, 70, 166],
    ['SURNAME', 178, 100, 80], ['TEST CASTRO', 178, 119, 105],
    ['GIVEN NAME', 178, 144, 90], ['MIRA', 178, 163, 50],
    ['MIDDLE NAME', 178, 183, 90], ['EXAMPLE', 178, 201, 70],
    ['SEX F DATE OF BIRTH 1996/03/15', 178, 222, 220], ['ADDRESS', 178, 243, 65],
    ['99 FIXTURE ROAD', 178, 262, 114], ['SAMPLE CITY', 178, 282, 110],
    ['METRO MANILA', 178, 301, 100], ['PHILIPPINES 0000', 178, 320, 125],
  );
  assert.equal(fields.idType, 'UMID');
  assert.equal(fields.idNumber, '0001-0002345-6');
  assert.equal(fields.printedName, 'MIRA EXAMPLE TEST CASTRO');
  assert.equal(fields.birthDate, '1996/03/15');
  assert.equal(fields.address, '99 FIXTURE ROAD SAMPLE CITY METRO MANILA PHILIPPINES 0000');
});

test('reads an unlabeled PhilHealth PIN and adjacent name without using the barcode line', () => {
  const image = [
    ['Guide to PhilHealth membership', 25, 15, 410],
    ['PhilHealth', 320, 250, 64, 12], ['00-00001234-5', 206, 298, 102, 12],
    ['TEST CASTRO, MIRA', 206, 311, 110, 12], ['MARCH 15, 1996 - FEMALE', 206, 323, 130, 12],
    ['00000012345', 207, 366, 104, 12],
  ];
  const fields = readReferenceCard(...image);
  assert.equal(fields.idType, 'PhilHealth ID');
  assert.equal(fields.idNumber, '00-00001234-5');
  assert.equal(fields.printedName, 'TEST CASTRO, MIRA');
  assert.equal(fields.birthDate, 'MARCH 15, 1996');
  assert.equal(readReferenceCard(...image.filter(([label]) => label !== '00-00001234-5')).idNumber, null);
  assert.equal(readReferenceCard(...image, ['00-00004321-5', 206, 385, 102, 12]).idNumber, null);
});

test('reads the LTO combined name caption and keeps license and agency codes separate', () => {
  const fields = readReferenceCard(
    ['LAND TRANSPORTATION OFFICE', 143, 54, 238], ["NON-PROFESSIONAL DRIVER'S LICENSE", 105, 74, 300],
    ['Last Name, First Name, Middle Name', 185, 104, 200],
    ['TEST CASTRO, MIRA EXAMPLE', 185, 128, 240],
    ['Date of Birth', 258, 154, 68], ['1996/03/15', 258, 173, 82],
    ['License No.', 185, 214, 75], ['Expiration Date', 275, 214, 101], ['Agency Code', 396, 214, 83],
    ['X01-02-000345', 185, 234, 84], ['2032/03/15', 275, 234, 90], ['X42', 396, 234, 35],
  );
  assert.equal(fields.idType, "Driver's License");
  assert.equal(fields.printedName, 'TEST CASTRO, MIRA EXAMPLE');
  assert.equal(fields.idNumber, 'X01-02-000345');
  assert.equal(fields.expiryDate, '2032/03/15');
  assert.equal(fields.issuingAuthority, 'LAND TRANSPORTATION OFFICE');
});

test('reads a Postal ID PRN and preserves a printed two-digit year', () => {
  const image = [
    ['Philippine Postal Corporation', 120, 25, 200], ['POSTAL IDENTITY CARD', 120, 44, 143],
    ['First Name, Middle Name, Surname, Suffix', 167, 102, 215],
    ['MIRA EXAMPLE TEST CASTRO', 165, 121, 235],
    ['Address', 165, 143, 71], ['999 SAMPLE ROAD', 165, 160, 140],
    ['BRGY. EXAMPLE', 165, 181, 100], ['0000 SAMPLE CITY', 165, 200, 128],
    ['Date of Birth', 235, 221, 85], ['15 Mar 96', 235, 241, 72],
    ['Valid Until', 319, 264, 60], ['16 Mar 28', 319, 283, 68], ['PRN 000000123456 P', 25, 288, 177],
  ];
  const fields = readReferenceCard(...image);
  assert.equal(fields.idType, 'Postal ID');
  assert.equal(fields.idNumber, '000000123456 P');
  assert.equal(fields.printedName, 'MIRA EXAMPLE TEST CASTRO');
  assert.equal(fields.address, '999 SAMPLE ROAD BRGY. EXAMPLE 0000 SAMPLE CITY');
  assert.equal(fields.birthDate, '15 Mar 96');
  assert.equal(fields.expiryDate, '16 Mar 28');
  const unclearCaption = image.filter(([label]) => !/^First Name|^PRN/.test(label));
  const fallback = readReferenceCard(...unclearCaption, ['PAN 000000123456 P POSTAL', 25, 288, 177]);
  assert.equal(fallback.printedName, 'MIRA EXAMPLE TEST CASTRO');
  assert.equal(fallback.idNumber, '000000123456 P');
});

test('reads national and municipal Senior Citizen ID layouts without filling obscured fields', () => {
  const national = readReferenceCard(
    ['NATIONAL COMMISSION OF SENIOR CITIZENS', 235, 60, 370], ['SENIOR CITIZEN ID', 339, 91, 180],
    ['Apelyido / Surname', 281, 160, 120], ['TEST CASTRO', 281, 180, 109],
    ['Pangalan / Given Name', 281, 207, 150], ['MIRA', 281, 225, 50],
    ['Panggitnang Apelyido / Middle Name', 281, 250, 190], ['EXAMPLE', 281, 268, 65],
    ['ID NUMBER', 765, 364, 89], ['0000001234567890', 714, 386, 177], ['000000', 833, 215, 79],
  );
  assert.equal(national.printedName, 'MIRA EXAMPLE TEST CASTRO');
  assert.equal(national.idType, 'Senior Citizen ID');
  assert.equal(national.idNumber, '0000001234567890');
  assert.equal(national.issuingAuthority, 'NATIONAL COMMISSION OF SENIOR CITIZENS');
  const municipal = readReferenceCard(
    ['OFFICE OF THE SENIOR CITIZEN AFFAIRS', 180, 69, 345], ['NAME: MIRA EXAMPLE TEST CASTRO', 67, 120, 295],
    ['ADRESS: I.', 67, 158, 82], ['Gender: FEMALE', 67, 187, 120],
    ['Date of Birth: MARCH 15, 1956', 67, 222, 225], ['CONTROL NO.', 67, 254, 98],
    ['14 MAY 2025', 552, 272, 108], ['DATE ISSUED', 548, 292, 115],
  );
  assert.equal(municipal.idType, 'Senior Citizen ID');
  assert.equal(municipal.printedName, 'MIRA EXAMPLE TEST CASTRO');
  assert.equal(municipal.issueDate, '14 MAY 2025');
  assert.equal(municipal.address, null);
  assert.equal(municipal.idNumber, null);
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

test('prepares multiple proofs in the background and reuses the results on demand', async () => {
  const scanned = [];
  const ocr = createRegistrationProofOcr({
    findProof: async id => ({ revision: id, mime_type: 'image/png', proof_type: 'ID', bytes: Buffer.from(id) }),
    decrypt: proof => proof.bytes,
    extract: async bytes => {
      scanned.push(bytes.toString());
      return { name: 'Synthetic Test' };
    },
  });
  ocr.warm(1);
  ocr.warm(2);
  ocr.warm(1);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(scanned, ['1', '2']);
  assert.deepEqual((await ocr.read(2)).fields, { name: 'Synthetic Test' });
  assert.deepEqual(scanned, ['1', '2']);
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
