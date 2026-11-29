import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import sharp from 'sharp';
import { registrationPrivacyNotice } from '../../services/registrationPrivacy.js';

export const privacyAcknowledgment = { privacyNoticeVersion: registrationPrivacyNotice().version, privacyAcknowledged: true };

export async function mockProofScanner() {
  let result = 'stream: OK\0';
  const server = createServer(socket => {
    let payload = Buffer.alloc(0);
    socket.on('data', chunk => {
      payload = Buffer.concat([payload, chunk]);
      if (payload.length < 14) return;
      assert.equal(payload.subarray(0, 10).toString(), 'zINSTREAM\0');
      const length = payload.readUInt32BE(10);
      if (payload.length < 18 + length) return;
      assert.equal(payload.readUInt32BE(14 + length), 0);
      socket.end(result);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    configure: {
      REGISTRATION_PROOF_KEY: '39'.repeat(32), REGISTRATION_CLAMD_HOST: '127.0.0.1',
      REGISTRATION_CLAMD_PORT: String(server.address().port),
    },
    reply(value) { result = `stream: ${value}\0`; },
    close() { return new Promise(resolve => server.close(resolve)); },
  };
}

export const syntheticProof = () => sharp({ create: { width: 20, height: 24, channels: 3, background: '#ddffee' } }).png().toBuffer();

export function withProof(fields, bytes, name = 'sample.png') {
  const form = new FormData();
  for (const [key, value] of Object.entries({ ...privacyAcknowledgment, proofType: 'ID', ...fields })) form.set(key, value);
  if (bytes) form.set('proof', new Blob([bytes]), name);
  return form;
}
