import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyHostContract } from '../verify-host-contract.mjs';

const valid = () => ({
  isolatedTest: { revision: 3, checksum: 'a'.repeat(64), evidenceChecksum: 'b'.repeat(64), runId: 'run-1', result: 'pass' },
  rfsEvents: [{ eventId: 'e1', address: 'huaweicloud_vpc.vpc', node: 'vpc', status: 'succeeded', timestamp: '2026-12-02T00:00:00Z' }],
  healthCheck: { address: 'http://127.0.0.1:9119/', strategy: 'http', status: 'pass', checkedAt: '2026-12-02T00:00:00Z', check: { status: 200 } },
  hostConsent: { releaseVersion: '1.0.0', paramsHash: 'p', quoteId: 'q', planDigest: 'd', expiresAt: '2026-12-02T00:00:00Z', result: 'allowed' },
  epsEvidence: { requestedAt: '2026-12-02T00:00:00Z', headers: { 'X-Domain-Id': 'domain-test-0001' } },
  flavorEvidence: { requestedAt: '2026-12-02T00:00:00Z', flavorId: 'x1.2u.4g' },
  cidrEvidence: { requestedAt: '2026-12-02T00:00:00Z', plannedCidrs: ['172.16.0.0/16'] }
});

test('valid host contract evidence passes', () => {
  const result = verifyHostContract(valid());
  assert.equal(result.ok, true);
  assert.equal(result.errors.length, 0);
  assert.ok(Object.values(result.sections).every((section) => section.ok));
});

test('missing isolatedTest field rejects', () => {
  const evidence = valid();
  delete evidence.isolatedTest.checksum;
  const result = verifyHostContract(evidence);
  assert.equal(result.ok, false);
  assert.equal(result.sections.isolatedTest.ok, false);
  assert.match(result.sections.isolatedTest.errors.join('\n'), /checksum/);
});

test('invalid isolatedTest checksum rejects', () => {
  const evidence = valid();
  evidence.isolatedTest.checksum = 'not-hex';
  const result = verifyHostContract(evidence);
  assert.equal(result.ok, false);
  assert.match(result.sections.isolatedTest.errors.join('\n'), /64 位 hex/);
});

test('unknown rfs status returns a warning instead of failing', () => {
  const evidence = valid();
  evidence.rfsEvents[0].status = 'pending-unknown';
  const result = verifyHostContract(evidence);
  assert.equal(result.ok, true);
  assert.equal(result.sections.rfsEvents.ok, true);
  assert.equal(result.sections.rfsEvents.warnings.length, 1);
  assert.match(result.sections.rfsEvents.warnings[0], /未知状态/);
});

test('healthCheck pass without check or probe rejects', () => {
  const evidence = valid();
  delete evidence.healthCheck.check;
  evidence.healthCheck.claimsOk = true;
  const result = verifyHostContract(evidence);
  assert.equal(result.ok, false);
  assert.match(result.sections.healthCheck.errors.join('\n'), /check 或 probe/);
});

test('hostConsent non-allowed result rejects', () => {
  const evidence = valid();
  evidence.hostConsent.result = 'expired';
  const result = verifyHostContract(evidence);
  assert.equal(result.ok, false);
  assert.match(result.sections.hostConsent.errors.join('\n'), /须为 allowed/);
});

test('epsEvidence without headers or httpStatus rejects', () => {
  const evidence = valid();
  delete evidence.epsEvidence.headers;
  const result = verifyHostContract(evidence);
  assert.equal(result.ok, false);
  assert.match(result.sections.epsEvidence.errors.join('\n'), /headers 或 httpStatus/);
});
