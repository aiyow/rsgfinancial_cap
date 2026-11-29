import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import sharp from 'sharp';
import { createRapidOcrRunner, rapidOcrSource, scanRapidOcrImage } from '../services/rapidOcr.js';
import { analyzeReceipt, rapidOcrSpansToText } from '../services/receipts.js';
import { analyzeReceiptImages } from '../services/receiptBatches.js';

const span = (text, x, y, score = 0.9) => ({
  text, score, polygon: [[x, y], [x + 60, y], [x + 60, y + 12], [x, y + 12]],
});

function fakeWorker(onImage) {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.kill = () => { queueMicrotask(() => child.emit('close', null)); };
  let size;
  const send = data => child.stdout.write(JSON.stringify(data) + '\n');
  child.stdin.on('data', (chunk) => {
    if (size === undefined) {
      size = chunk.readUInt32BE(0);
      return;
    }
    assert.equal(chunk.length, size);
    size = undefined;
    onImage(send, child);
  });
  queueMicrotask(() => send({ ready: true }));
  return child;
}

test('RapidOCR keeps one worker warm for multiple reads and jobs', async (t) => {
  let workers = 0;
  const spans = [span('fixture', 0, 0)];
  const runner = createRapidOcrRunner({ start: () => {
    workers++;
    return fakeWorker(send => send({ spans, decodeMs: 0, inferenceMs: 0 }));
  } });
  t.after(runner.close);
  const image = Buffer.from('fake protocol frame');
  const timing = {};
  assert.deepEqual(await runner.run(async read => [await read(image), await read(image)], { timing }), [spans, spans]);
  assert.deepEqual(await runner.run(read => read(image)), spans);
  assert.equal(workers, 1);
  assert.ok(timing.workerInitMs >= 0);
  assert.ok(timing.recognitionMs >= 0);
  assert.ok(timing.ipcMs >= 0);
});

test('idle worker closure allows a later job to start a fresh worker', async (t) => {
  let workers = 0;
  const stopped = Promise.withResolvers();
  const runner = createRapidOcrRunner({ idleMs: 15, start: () => {
    const child = fakeWorker(send => send({ spans: [] }));
    if (++workers === 1) child.once('close', stopped.resolve);
    return child;
  } });
  t.after(runner.close);
  await runner.run(read => read(Buffer.from('fixture')));
  const guard = setTimeout(() => stopped.reject(Error('Worker did not become idle')), 2000);
  try { await stopped.promise; } finally { clearTimeout(guard); }
  await runner.run(read => read(Buffer.from('fixture')));
  assert.equal(workers, 2);
});

test('the OCR queue bounds waiting jobs and removes jobs whose queue time expires', async (t) => {
  const runner = createRapidOcrRunner();
  t.after(runner.close);
  const gate = Promise.withResolvers();
  const running = runner.run(() => gate.promise);
  const queueTimeout = runner.run(() => assert.fail('An expired job ran'), { timeoutMs: 25 });
  const queued = Array.from({ length: 3 }, () => runner.run(() => 'ran'));
  try {
    await assert.rejects(runner.run(() => assert.fail('An over-capacity job ran')), { code: 'OCR_BUSY' });
    await assert.rejects(queueTimeout, { code: 'OCR_TIMEOUT' });
    queued.push(runner.run(() => 'ran'));
  } finally {
    gate.resolve();
  }
  await running;
  assert.deepEqual(await Promise.all(queued), ['ran', 'ran', 'ran', 'ran']);
});

test('recognition timeout, worker death, and malformed replies restart the worker', async (t) => {
  let workers = 0;
  const runner = createRapidOcrRunner({ start: () => {
    const index = workers++;
    return fakeWorker((send, child) => {
      if (index === 1) child.kill();
      else if (index === 2) send({ spans: [span('bad score', 0, 0, 2)] });
      else if (index > 2) send({ spans: [] });
    });
  } });
  t.after(runner.close);
  const job = read => read(Buffer.from('fixture'));
  await assert.rejects(runner.run(job, { timeoutMs: 60 }), { code: 'OCR_TIMEOUT' });
  await assert.rejects(runner.run(job), { code: 'OCR_WORKER_ERROR' });
  await assert.rejects(runner.run(job), { code: 'OCR_WORKER_ERROR' });
  assert.deepEqual(await runner.run(job), []);
  assert.equal(workers, 4);
});

function receiptImage(width = 700, height = 800) {
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 700 800"><rect width="700" height="800" fill="white"/><text x="30" y="60" font-size="42">Payment receipt fixture</text></svg>`);
  return sharp(svg).png().toBuffer();
}

const first = [
  span('123456789', 150, 90, 0.98), span('Nov 19, 2026', 40, 120, 0.98),
  span('PHP 123.00', 150, 60, 0.98), span('Reference No.', 40, 90, 0.98), span('Amount', 40, 60, 0.98),
];

test('a clear receipt uses one pass, reports field confidence, and fits the aspect-preserving cap', async () => {
  assert.equal(rapidOcrSpansToText(first), 'Amount PHP 123.00\nReference No. 123456789\nNov 19, 2026');
  const image = await receiptImage(1000, 1900);
  const timing = {};
  const sizes = [];
  const analysis = await analyzeReceipt(image, 'GCASH', { timing, recognize: async (buffer) => {
    const { width, height } = await sharp(buffer).metadata();
    sizes.push([width, height]);
    return first;
  } });
  assert.deepEqual(sizes, [[758, 1440]]);
  assert.equal(analysis.amount, 123);
  assert.equal(analysis.paymentDate, '2026-11-19');
  assert.equal(analysis.referenceNo, '123456789');
  assert.deepEqual(analysis.fieldConfidence, { amount: 98, referenceNo: 98, paymentDate: 98 });
  assert.equal(analysis.confidence, 98);
  assert.equal(analysis.complete, true);
  assert.deepEqual(timing.fallbackReasons, []);
});

test('a weak key field triggers a fallback, stronger valid values win and disagreements are flagged', async () => {
  const timings = {};
  let passes = 0;
  const analysis = await analyzeReceipt(await receiptImage(), 'GCASH', {
    timing: timings,
    recognize: async () => ++passes === 1 ? [
      ...first.slice(0, 2), { ...first[2], score: 0.86 }, ...first.slice(3),
    ] : [
      span('Amount PHP 124.00', 40, 60, 0.99), span('Reference No. 123456788', 40, 90, 0.97),
    ],
  });
  assert.equal(passes, 2);
  assert.deepEqual(timings.fallbackReasons, ['LOW_FIELD_CONFIDENCE']);
  assert.equal(analysis.amount, 124);
  assert.equal(analysis.paymentDate, '2026-11-19');
  assert.equal(analysis.referenceNo, '123456789');
  assert.equal(analysis.complete, true);
  assert.equal(analysis.warnings.length, 2);
  assert.ok(analysis.warnings.every(warning => warning.includes('conflicting')));
});

test('fallback recovers a malformed receipt reference and a mislabeled or missing sample ID field', async () => {
  let passes = 0;
  const image = await receiptImage();
  const analysis = await analyzeReceipt(image, 'GCASH', {
    recognize: async () => ++passes === 1 ? first.filter((_, index) => index !== 0)
      : [span('Reference No. 123456789', 40, 90, 0.98)],
  });
  assert.equal(analysis.complete, true);
  assert.equal(analysis.referenceNo, '123456789');

  const timing = {};
  passes = 0;
  const readings = await scanRapidOcrImage(rapidOcrSource(image), spans => {
    const value = /^\d{9}$/.test(spans[0].text) ? spans[0].text : null;
    return { fields: { documentNo: value }, fieldConfidence: { documentNo: value ? spans[0].score : null } };
  }, {
    timing,
    recognize: async () => [span(++passes === 1 ? '123' : '123456789', 0, 0, 0.98)],
  });
  assert.deepEqual(timing.fallbackReasons, ['FIELDS_MISSING_OR_AMBIGUOUS']);
  assert.equal(readings.retry.fields.documentNo, '123456789');
});

test('batch progress reports images in order without including OCR text or field values', async () => {
  const timing = {};
  const progress = [];
  const image = await receiptImage();
  const result = await analyzeReceiptImages([{ buffer: image }, { buffer: image }], 'OTHER', undefined, {
    timing, onImageProgress: metrics => progress.push(metrics), recognize: async () => first,
  });
  assert.equal(result.complete, true);
  assert.deepEqual(progress.map(metrics => [metrics.position, metrics.total]), [[1, 2], [2, 2]]);
  assert.deepEqual(progress, timing.imageTimings);
  assert.ok(progress.every(metrics => metrics.pass1.elapsedMs >= 0 && !metrics.pass2));
  assert.equal(JSON.stringify(progress).includes('123456789'), false);
});

test('invalid images, excessive dimensions, and low-quality images are distinguished before OCR', async () => {
  const recognize = () => assert.fail('OCR started on a rejected image');
  await assert.rejects(analyzeReceipt(Buffer.from('not an image'), 'OTHER', { recognize }), { code: 'OCR_UNREADABLE' });
  const blank = (width, height) => sharp({ create: { width, height, channels: 3, background: 'white' } }).png().toBuffer();
  const oversized = await blank(5001, 4000);
  await assert.rejects(analyzeReceipt(oversized, 'OTHER', { recognize }), { code: 'OCR_UNREADABLE' });
  assert.equal((await analyzeReceipt(await blank(599, 800), 'OTHER', { recognize })).quality.status, 'LOW_RESOLUTION');
  assert.equal((await analyzeReceipt(await blank(600, 600), 'OTHER', { recognize })).quality.status, 'BLURRY');
});
