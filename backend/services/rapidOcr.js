import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import sharp from 'sharp';

const workerPath = fileURLToPath(new URL('../ocr/rapid_worker.py', import.meta.url));
const localPython = fileURLToPath(new URL(
  process.platform === 'win32' ? '../.venv-ocr/Scripts/python.exe' : '../.venv-ocr/bin/python',
  import.meta.url,
));
const CAPACITY = 4;
const MAX_REPLY_BYTES = 2 * 1024 * 1024;
export const MAX_OCR_INPUT_PIXELS = 20_000_000;
const MAX_WORKER_SIDE = 2048; // Also enforced by the Python worker.

function setting(name, fallback, min, max, integer = true) {
  const configured = process.env[`RAPIDOCR_${name}`]?.trim();
  const value = Number(configured);
  return configured && Number.isFinite(value) && value >= min && value <= max
    && (!integer || Number.isInteger(value)) ? value : fallback;
}

export const rapidOcrBackgroundTimeoutMs = () => setting('BACKGROUND_TIMEOUT_MS', 180_000, 1_000, 360_000);
export const rapidOcrFieldThreshold = () => setting('MIN_FIELD_CONFIDENCE', 0.90, 0, 1, false);

export function rapidOcrSource(buffer) {
  return sharp(buffer, { limitInputPixels: MAX_OCR_INPUT_PIXELS }).autoOrient().flatten({ background: '#ffffff' });
}

export async function timeOcrPhase(timing, phase, run) {
  if (!timing) return run();
  const start = performance.now();
  try {
    return await run();
  } finally {
    timing[phase] = (timing[phase] ?? 0) + performance.now() - start;
  }
}

export function rapidOcrTextConfidence(spans) {
  const characters = spans.reduce((sum, span) => sum + span.text.trim().length, 0);
  return characters ? spans.reduce((sum, span) => sum + span.score * span.text.trim().length, 0) / characters : null;
}

export function rapidOcrRows(spans) {
  const boxes = spans.filter(span => /[\p{L}\p{N}]/u.test(span.text)).map(span => {
    const xs = span.polygon.map(point => point[0]);
    const ys = span.polygon.map(point => point[1]);
    const top = Math.min(...ys);
    const bottom = Math.max(...ys);
    return { text: span.text, score: span.score, left: Math.min(...xs), center: (top + bottom) / 2, height: bottom - top };
  }).sort((a, b) => a.center - b.center || a.left - b.left);
  const rows = [];
  for (const box of boxes) {
    const row = rows.find(item => Math.abs(item.center - box.center) < Math.min(item.height, box.height) / 2);
    if (row) row.parts.push(box);
    else rows.push({ center: box.center, height: box.height, parts: [box] });
  }
  return rows.map(row => ({
    text: row.parts.sort((a, b) => a.left - b.left).map(part => part.text).join(' '),
    score: Math.min(...row.parts.map(part => part.score)),
  }));
}

// The caller interprets document-specific fields. A null field means absent or invalid.
export async function scanRapidOcrImage(source, assess, options = {}) {
  const { recognize, timing, passTiming = timing, timeoutMs, requiredFields } = options;
  if (!recognize) {
    return runRapidOcrJob(read => scanRapidOcrImage(source, assess, { ...options, recognize: read }), { timing, timeoutMs });
  }
  const maxSide = setting('MAX_SIDE', 1440, 640, MAX_WORKER_SIDE);
  async function pass(number, side, contrast) {
    const metrics = passTiming ? (passTiming[`pass${number}`] = {}) : undefined;
    const prepared = await timeOcrPhase(timing, 'preprocessMs', () => timeOcrPhase(metrics, 'prepMs', () => {
      const image = source.clone().resize({ width: side, height: side, fit: 'inside', withoutEnlargement: true });
      return (contrast ? image.greyscale().normalise() : image).png({ compressionLevel: 1 }).toBuffer();
    }));
    const spans = await timeOcrPhase(metrics, 'elapsedMs', () => recognize(prepared, metrics));
    return timeOcrPhase(metrics, 'parseMs', () => ({
      ...assess(spans), confidence: rapidOcrTextConfidence(spans),
    }));
  }

  const first = await pass(1, maxSide, false);
  const reasons = [];
  if ((requiredFields ?? Object.keys(first.fields)).some(key => first.fields[key] == null)
    || first.needsReview) reasons.push('FIELDS_MISSING_OR_AMBIGUOUS');
  if (first.confidence == null || first.confidence < setting('MIN_AVERAGE_CONFIDENCE', 0.88, 0, 1, false)) reasons.push('LOW_AVERAGE_CONFIDENCE');
  if (Object.entries(first.fields).some(([key, value]) => value != null
    && (first.fieldConfidence[key] ?? 0) < rapidOcrFieldThreshold())) reasons.push('LOW_FIELD_CONFIDENCE');
  if (passTiming) passTiming.fallbackReasons = reasons;
  const fallbackSide = Math.max(maxSide, setting('FALLBACK_MAX_SIDE', 1600, 640, MAX_WORKER_SIDE));
  return { first, retry: reasons.length ? await pass(2, fallbackSide, true) : null };
}

export const OCR_ERRORS = Object.freeze({
  OCR_UNREADABLE: 'The OCR image could not be read.',
  OCR_TIMEOUT: 'Receipt OCR timed out.',
  OCR_WORKER_ERROR: 'Receipt OCR worker is unavailable.',
  OCR_BUSY: 'Receipt OCR queue is full.',
});

export function receiptOcrError(code) {
  return Object.assign(new Error(OCR_ERRORS[code]), { code });
}

export function rapidOcrPython() {
  return process.env.RAPIDOCR_PYTHON
    || (existsSync(localPython) ? localPython : process.platform === 'win32' ? 'python' : 'python3');
}

function startPython() {
  return spawn(rapidOcrPython(), ['-u', workerPath], {
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
  });
}

function isSpan(span) {
  return typeof span?.text === 'string' && span.text.length <= 256
    && Number.isFinite(span.score) && span.score >= 0 && span.score <= 1
    && Array.isArray(span.polygon) && span.polygon.length === 4
    && span.polygon.every((point) => Array.isArray(point) && point.length === 2
      && point.every(Number.isFinite));
}

function terminate(child) {
  if (process.platform !== 'win32' || !child.pid) {
    child.kill();
    return;
  }
  // A Windows virtual environment may launch Python through a redirector.
  // Stop its whole process tree so a timed-out inference cannot outlive it.
  const taskkill = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
  const killer = spawn(taskkill, ['/PID', String(child.pid), '/T', '/F'], {
    windowsHide: true, stdio: 'ignore',
  });
  function fallback() {
    child.stdin.destroy();
    child.kill();
  }
  killer.once('error', fallback);
  killer.once('close', (code) => {
    if (code !== 0) fallback();
  });
}

function connect(start) {
  const child = start();
  let pending;
  let buffer = Buffer.alloc(0);
  let stopping = false;
  let exited = false;

  function fail(error) {
    pending?.reject(error);
    pending = undefined;
  }

  const stopped = new Promise((resolve) => {
    child.once('close', () => {
      exited = true;
      fail(receiptOcrError('OCR_WORKER_ERROR'));
      resolve();
    });
  });

  function stop(error = receiptOcrError('OCR_WORKER_ERROR')) {
    fail(error);
    if (!stopping && !exited) {
      stopping = true;
      child.ref?.();
      child.stdin.ref?.();
      child.stdout.ref?.();
      terminate(child);
    }
    return stopped;
  }

  function nextReply() {
    return new Promise((resolve, reject) => {
      pending = { resolve, reject };
    });
  }

  child.on('error', () => { void stop(); });
  child.stdin.on('error', () => { void stop(); });
  child.stdout.on('error', () => { void stop(); });
  child.stdout.on('data', (chunk) => {
    if (stopping) return;
    buffer = Buffer.concat([buffer, chunk]);
    if (buffer.length > MAX_REPLY_BYTES) return void stop();
    const newline = buffer.indexOf(10);
    if (newline === -1) return;
    if (!pending || newline !== buffer.length - 1) return void stop();
    try {
      const reply = JSON.parse(buffer.toString('utf8', 0, newline));
      buffer = Buffer.alloc(0);
      const { resolve } = pending;
      pending = undefined;
      resolve(reply);
    } catch {
      void stop();
    }
  });

  return {
    ready: nextReply(),
    stop,
    get stopped() { return stopping || exited; },
    reference(active) {
      const method = active ? 'ref' : 'unref';
      child[method]?.();
      child.stdin[method]?.();
      child.stdout[method]?.();
    },
    async recognize(image) {
      const reply = nextReply();
      const header = Buffer.alloc(4);
      header.writeUInt32BE(image.length);
      child.stdin.write(header);
      child.stdin.write(image);
      const result = await reply;
      if (result?.error === 'OCR_UNREADABLE') throw receiptOcrError('OCR_UNREADABLE');
      if (!Array.isArray(result?.spans) || result.spans.length > 512 || !result.spans.every(isSpan)) {
        throw receiptOcrError('OCR_WORKER_ERROR');
      }
      return result;
    },
  };
}

export function createRapidOcrRunner({ start = startPython, idleMs } = {}) {
  const waiting = [];
  let active = false;
  let worker;
  let idle;

  async function close() {
    clearTimeout(idle);
    if (!worker) return;
    const stoppingWorker = worker;
    await stoppingWorker.stop();
    if (worker === stoppingWorker) worker = undefined;
  }

  function pump() {
    if (active || waiting.length === 0) return;
    const job = waiting.shift();
    active = true;
    clearTimeout(idle);
    void execute(job);
  }

  async function execute({ operation, controller, resolve, reject, timer, timing, queuedAt }) {
    const { signal } = controller;
    if (timing) timing.queueMs = performance.now() - queuedAt;
    try {
      const value = await operation(async (image, passTiming = timing) => {
        signal.throwIfAborted();
        if (worker?.stopped) await close();
        signal.throwIfAborted();
        if (!worker) {
          const started = performance.now();
          try {
            worker = connect(start);
            if ((await worker.ready)?.ready !== true) throw receiptOcrError('OCR_WORKER_ERROR');
          } finally {
            const startup = performance.now() - started;
            if (timing) timing.workerInitMs = startup;
            if (passTiming) passTiming.workerInitMs = startup;
          }
        }
        signal.throwIfAborted();
        worker.reference(true);
        const started = performance.now();
        try {
          const result = await worker.recognize(image);
          if (passTiming && Number.isFinite(result.decodeMs) && Number.isFinite(result.inferenceMs)) {
            passTiming.decodeMs = result.decodeMs;
            passTiming.inferenceMs = result.inferenceMs;
            passTiming.ipcMs = Math.max(0, performance.now() - started - result.decodeMs - result.inferenceMs);
          }
          return result.spans;
        } finally {
          if (timing) timing.recognitionMs = (timing.recognitionMs ?? 0) + performance.now() - started;
        }
      });
      signal.throwIfAborted();
      resolve(value);
    } catch (error) {
      const failure = Object.hasOwn(OCR_ERRORS, error?.code) ? error : receiptOcrError('OCR_WORKER_ERROR');
      reject(failure);
      if (failure.code !== 'OCR_UNREADABLE') await close();
    } finally {
      clearTimeout(timer);
      active = false;
      worker?.reference(false);
      idle = setTimeout(() => { void close(); }, idleMs ?? setting('IDLE_MS', 600_000, 1_000, 3_600_000));
      idle.unref();
      pump();
    }
  }

  function run(operation, { timeoutMs = setting('PREVIEW_TIMEOUT_MS', 30_000, 1_000, 60_000), timing } = {}) {
    if (waiting.length >= CAPACITY) return Promise.reject(receiptOcrError('OCR_BUSY'));
    return new Promise((resolve, reject) => {
      const controller = new AbortController();
      const job = { operation, controller, resolve, reject, timing, queuedAt: performance.now() };
      job.timer = setTimeout(() => {
        const error = receiptOcrError('OCR_TIMEOUT');
        controller.abort(error);
        const index = waiting.indexOf(job);
        if (index !== -1) waiting.splice(index, 1);
        else if (worker) void worker.stop(error);
        reject(error);
      }, timeoutMs);
      waiting.push(job);
      pump();
    });
  }

  return { run, close };
}

const runner = createRapidOcrRunner();
export const runRapidOcrJob = runner.run;
export const closeRapidOcrWorker = runner.close;
