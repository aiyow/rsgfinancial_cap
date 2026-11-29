import sharp from 'sharp';
import { analyzeReceiptImages } from '../services/receiptBatches.js';
import { analyzeReceiptWithTesseract, rapidOcrSpansToText, recognizeTesseractText } from '../services/receipts.js';
import { closeRapidOcrWorker, rapidOcrSource, scanRapidOcrImage } from '../services/rapidOcr.js';

const layouts = ['digital', 'tight crop', 'angled paper', 'low-light paper'];
const banks = ['BDO', 'GCASH', 'MAYA', 'BPI', 'GOTYME', 'OTHER'];
const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'];
const receiptFields = ['amount', 'referenceNo', 'paymentDate'];

async function render(lines, layout, variant = 0) {
  const tight = layout === 'tight crop';
  const paper = layout.includes('paper');
  const low = layout === 'low-light paper';
  const width = tight ? 460 + variant * 25 : paper ? 1040 : 800;
  const height = tight ? 360 + variant * 12 : paper ? 930 : 1000;
  const x = tight ? 24 : paper ? 238 : 60;
  const y = tight ? 51 : paper ? 258 : 120;
  const spacing = tight ? 42 : paper ? 52 : 67;
  const font = tight ? 19 + variant % 3 : paper ? 25 : 32;
  const angle = layout === 'angled paper' ? (variant % 2 ? -1 : 1) * (6 + variant) : low ? (variant % 2 ? -3 : 2) : 0;
  const foreground = low ? '#29282b' : '#172229';
  const escaped = (value) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <defs><linearGradient id="paper"><stop stop-color="${low ? '#77746d' : '#fffdf4'}"/><stop offset="1" stop-color="${low ? '#4c4946' : '#e7e4d8'}"/></linearGradient></defs>
    <rect width="100%" height="100%" fill="${low ? '#292827' : paper ? '#b3aba1' : '#f4fbf7'}"/>
    <g transform="rotate(${angle} ${width / 2} ${height / 2})">
    <rect x="${paper ? 175 : 0}" y="${paper ? 175 : 0}" width="${paper ? 690 : width}" height="${paper ? 580 : height}" rx="5" fill="${paper ? 'url(#paper)' : '#fff'}"/>
    <g fill="${foreground}" font-family="${paper ? 'monospace' : 'Arial, sans-serif'}" font-size="${font}">
    ${lines.map((line, i) => `<text x="${x}" y="${y + i * spacing}">${escaped(line)}</text>`).join('')}
    </g></g></svg>`;
  const image = sharp(Buffer.from(svg));
  return (low ? image.blur(0.6 + (variant % 3) * 0.2) : image).png().toBuffer();
}

function receipt(index, layout, variant) {
  const receiptType = banks[variant];
  const brand = ['BDO', 'GCash', 'Maya', 'BPI', 'GoTyme Bank', 'Paper receipt'][variant];
  const amount = 101 + index * 27.25;
  const day = 10 + variant;
  const paymentDate = `2026-${String(variant + 1).padStart(2, '0')}-${day}`;
  const referenceNo = variant === 4 ? String(600037020601913 + index) : `837601${String(index).padStart(5, '0')}`;
  const amountLine = `Amount PHP ${amount.toFixed(2)}`;
  const dateLine = `${months[variant]} ${day}, 2026 10:04 AM`;
  const refLine = `Reference No. ${referenceNo}`;
  return { group: layout, receiptType, labels: { amount, referenceNo, paymentDate }, lines: [
    brand, 'Payment successful', amountLine, refLine, dateLine, 'Service Fee PHP 0.00',
  ] };
}

async function createFixtures() {
  const fixtures = [];
  for (const [layoutIndex, layout] of layouts.entries()) {
    for (let variant = 0; variant < 6; variant++) {
      const item = receipt(layoutIndex * 6 + variant, layout, variant);
      fixtures.push({ ...item, files: [{ buffer: await render(item.lines, layout, variant) }] });
    }
  }
  const base = receipt(31, 'multi-image', 0);
  const [brand, heading, amount, ref, date] = base.lines;
  fixtures.push({
    ...base, label: 'complementary', files: [
      { buffer: await render([brand, heading, amount], 'digital') },
      { buffer: await render([brand, heading, ref, date], 'digital') },
    ],
  }, {
    ...base, label: 'conflicting amount', labels: { ...base.labels, amount: null }, files: [
      { buffer: await render(base.lines, 'digital') },
      { buffer: await render([brand, heading, 'Amount PHP 23.18', ref, date], 'digital') },
    ],
  });
  const ids = [];
  for (const [index, fullName] of ['ALEX SAMPLE', 'SAM EXAMPLE', 'MORGAN FIXTURE', 'CASEY MOCK'].entries()) {
    const documentNo = `827391${index}02`;
    const buffer = await render(['SYNTHETIC SAMPLE CARD', `Name: ${fullName}`, `Card No. ${documentNo}`],
      ['digital', 'digital', 'angled paper', 'low-light paper'][index], index);
    ids.push({ buffer, labels: { fullName, documentNo } });
  }
  return { fixtures, ids };
}

function record(counters, labels, actual) {
  for (const [field, expected] of Object.entries(labels)) {
    const value = actual[field] ?? null;
    const counts = counters[field] ??= { exact: 0, wrong: 0, blank: 0 };
    if (value === expected) counts.exact++;
    else if (value == null) counts.blank++;
    else counts.wrong++;
  }
}

function latency(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const percentile = (value) => Math.round(sorted[Math.ceil(sorted.length * value) - 1]);
  return { count: sorted.length, p50Ms: percentile(0.5), p95Ms: percentile(0.95) };
}

function parseSampleId(raw) {
  return {
    fullName: raw.match(/\bname\s*:\s*([A-Z ]+)/i)?.[1].trim().toUpperCase() ?? null,
    documentNo: raw.match(/\bcard\s+no\.?\s*:?\s*(\d+)/i)?.[1] ?? null,
  };
}

function assessSampleId(spans) {
  const fields = parseSampleId(rapidOcrSpansToText(spans));
  if (!/^\d{9}$/.test(fields.documentNo ?? '')) fields.documentNo = null;
  const fieldConfidence = Object.fromEntries(Object.entries(fields).map(([key, value]) => {
    const match = value && spans.find(span => span.text.toUpperCase().includes(value));
    return [key, match ? match.score : null];
  }));
  return { fields, fieldConfidence };
}

async function run(engine) {
  const { fixtures, ids } = await createFixtures();
  const tesseract = engine === 'tesseract';
  const analyze = tesseract ? analyzeReceiptWithTesseract : undefined;
  const analyzeItem = (fixture, options = {}) =>
    analyzeReceiptImages(fixture.files, fixture.receiptType, analyze, { timeoutMs: 30_000, ...options });
  const started = performance.now();
  await analyzeItem(fixtures[0]);
  const coldMs = Math.round(performance.now() - started);

  const receiptResults = {};
  const warmReceipts = [];
  const multiImage = [];
  const receiptPasses = { primary: 0, fallback: 0 };
  const cropProbe = { fields: {}, accepted: 0 };
  for (const item of fixtures) {
    const stats = receiptResults[item.group] ??= { fields: {}, qualityRejected: 0 };
    const start = performance.now();
    const timing = {};
    const analysis = await analyzeItem(item, { timing });
    for (const image of timing.imageTimings ?? []) {
      if (image.pass1) receiptPasses.primary++;
      if (image.pass2) receiptPasses.fallback++;
    }
    if (analysis.quality.status === 'GOOD') warmReceipts.push(performance.now() - start);
    else stats.qualityRejected++;
    record(stats.fields, item.labels, analysis);
    if (item.label) {
      multiImage.push({ case: item.label, exactFields: receiptFields.filter(field => analysis[field] === item.labels[field]),
        conflictingAmountWithheld: item.labels.amount === null ? analysis.amount === null : undefined });
    }
    if (item.group === 'tight crop' && analysis.quality.status === 'LOW_RESOLUTION') {
      const probe = await analyzeItem(item, { allowTightCrop: true });
      if (probe.quality.status === 'GOOD') cropProbe.accepted++;
      record(cropProbe.fields, item.labels, probe);
    }
  }

  const idResults = {};
  const warmIds = [];
  const idPasses = { primary: 0, fallback: 0 };
  for (const { buffer, labels } of ids) {
    const start = performance.now();
    let fields;
    if (tesseract) fields = parseSampleId(await recognizeTesseractText(buffer));
    else {
      const { first, retry } = await scanRapidOcrImage(rapidOcrSource(buffer), assessSampleId);
      idPasses.primary++;
      if (retry) idPasses.fallback++;
      fields = Object.fromEntries(Object.entries(first.fields).map(([key, value]) => [
        key, retry?.fields[key] != null && (value == null
          || (retry.fieldConfidence[key] ?? -1) > (first.fieldConfidence[key] ?? -1)) ? retry.fields[key] : value,
      ]));
    }
    warmIds.push(performance.now() - start);
    record(idResults, labels, fields);
  }
  return { engine, coldMs, warmReceipts: latency(warmReceipts), warmIds: latency(warmIds),
    receiptResults, cropProbe, multiImage, idResults, ...(!tesseract && { receiptPasses, idPasses }) };
}

try {
  console.log(JSON.stringify(await run(process.argv[2])));
} catch (error) {
  console.log(JSON.stringify({ code: error.code ?? 'OCR_BENCHMARK_ERROR' }));
  process.exitCode = 1;
} finally {
  await closeRapidOcrWorker();
}
