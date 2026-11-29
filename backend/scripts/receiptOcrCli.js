import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { rapidOcrPython } from '../services/rapidOcr.js';

const mode = process.argv[2];
const scripts = {
  models: ['../ocr/rapid_worker.py', '--prepare-models'],
  benchmark: ['../ocr/benchmark.py', process.execPath],
};
if (!Object.hasOwn(scripts, mode)) throw new Error('Choose models or benchmark.');
const [script, ...args] = scripts[mode];
const child = spawn(rapidOcrPython(), [fileURLToPath(new URL(script, import.meta.url)), ...args], {
  stdio: 'inherit',
  windowsHide: true,
});
child.on('error', () => {
  console.error('Could not start Python. Set up the OCR virtual environment first.');
  process.exitCode = 1;
});
child.on('close', (code) => { process.exitCode = code ?? 1; });
