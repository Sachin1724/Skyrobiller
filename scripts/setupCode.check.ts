// Run: node scripts/setupCode.check.ts
import assert from 'node:assert/strict';
import { decodeSetupCode } from '../src/lib/setupCode.ts';

const enc = (v: unknown) => 'SKY1-' + Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');

assert.deepEqual(decodeSetupCode(enc({ email: 'terminal-ab12@terminals.skyrostore.local', password: 'p/w+=_-é' })), { email: 'terminal-ab12@terminals.skyrostore.local', password: 'p/w+=_-é' });
assert.deepEqual(decodeSetupCode(`  ${enc({ email: 'a@b', password: 'c' })}\n`), { email: 'a@b', password: 'c' }); // pasted with spaces
assert.throws(() => decodeSetupCode(enc({ email: 'a@b', password: 'c' }).replace('SKY1-', 'SKY2-')), /not valid/);
assert.throws(() => decodeSetupCode('hello'), /not valid/);
assert.throws(() => decodeSetupCode(enc('not json')), /not valid/);
assert.throws(() => decodeSetupCode(enc({ email: 'a@b' })), /not valid/);
assert.throws(() => decodeSetupCode(enc({ email: '', password: 'x' })), /not valid/);
assert.throws(() => decodeSetupCode('SKY1-%%%'), /not valid/);

console.log('setupCode checks passed');
