// Run: node scripts/setupCode.check.ts
import assert from 'node:assert/strict';
import { decodeSetupCode } from '../src/lib/setupCode.ts';

const enc = (v: unknown) => 'SKY2-' + Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');

assert.deepEqual(decodeSetupCode(enc({ u: 'https://api.skyrostore.com', c: 'ab_-Cd12' })), { url: 'https://api.skyrostore.com', code: 'ab_-Cd12' });
assert.deepEqual(decodeSetupCode(`  ${enc({ u: 'https://é.example', c: 'x' })}\n`), { url: 'https://é.example', code: 'x' }); // pasted with spaces, non-ASCII survives
assert.throws(() => decodeSetupCode(enc({ u: 'a', c: 'b' }).replace('SKY2-', 'SKY1-')), /not valid/);
assert.throws(() => decodeSetupCode('hello'), /not valid/);
assert.throws(() => decodeSetupCode(enc('not json')), /not valid/);
assert.throws(() => decodeSetupCode(enc({ u: 'https://a' })), /not valid/);
assert.throws(() => decodeSetupCode(enc({ u: '', c: 'x' })), /not valid/);
assert.throws(() => decodeSetupCode('SKY2-%%%'), /not valid/);

console.log('setupCode checks passed');
