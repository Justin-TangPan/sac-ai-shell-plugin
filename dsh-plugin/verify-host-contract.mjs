import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const HEX64 = /^[a-f0-9]{64}$/i;
const text = (value) => typeof value === 'string' && value !== '';
const own = (obj, key) => obj && typeof obj === 'object' && Object.hasOwn(obj, key);

function shape(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return `${label} 证据缺失或不是对象`;
  }
  return null;
}

function verifyIsolatedTest(value) {
  const errors = [];
  const header = shape(value, 'isolatedTest');
  if (header) return { errors: [header], warnings: [] };
  if (!Number.isInteger(value.revision)) errors.push('isolatedTest.revision 须为整数');
  if (!text(value.checksum) || !HEX64.test(value.checksum)) errors.push('isolatedTest.checksum 须为 64 位 hex');
  if (!text(value.evidenceChecksum) || !HEX64.test(value.evidenceChecksum)) errors.push('isolatedTest.evidenceChecksum 须为 64 位 hex');
  if (!text(value.runId)) errors.push('isolatedTest.runId 须为非空文本');
  if (!['pass', 'fail'].includes(value.result)) errors.push('isolatedTest.result 须为 pass 或 fail');
  return { errors, warnings: [] };
}

function verifyRfsEvents(value) {
  const errors = [];
  const warnings = [];
  const known = new Set(['running', 'succeeded', 'failed']);
  if (!Array.isArray(value) || value.length === 0) return { errors: ['rfsEvents 须为非空数组'], warnings };
  value.forEach((event, index) => {
    const prefix = `rfsEvents[${index}]`;
    if (!event || typeof event !== 'object' || Array.isArray(event)) {
      errors.push(`${prefix} 须为对象`);
      return;
    }
    for (const key of ['eventId', 'address', 'node', 'status', 'timestamp']) {
      if (!text(event[key])) errors.push(`${prefix}.${key} 缺失`);
    }
    if (text(event.status) && !known.has(event.status)) warnings.push(`${prefix}.status 未知状态：${event.status}`);
  });
  return { errors, warnings };
}

function verifyHealthCheck(value) {
  const errors = [];
  const header = shape(value, 'healthCheck');
  if (header) return { errors: [header], warnings: [] };
  for (const key of ['address', 'strategy', 'checkedAt']) {
    if (!text(value[key])) errors.push(`healthCheck.${key} 缺失`);
  }
  if (!['pass', 'fail', 'unknown'].includes(value.status)) {
    errors.push('healthCheck.status 须为 pass|fail|unknown');
  } else if (value.status === 'pass') {
    const hasCheck = own(value, 'check') && value.check != null;
    const hasProbe = own(value, 'probe') && value.probe != null;
    if (!hasCheck && !hasProbe) errors.push('healthCheck.status=pass 需要 check 或 probe 证据，不能只凭 claimsOk');
  }
  return { errors, warnings: [] };
}

function verifyHostConsent(value) {
  const errors = [];
  const header = shape(value, 'hostConsent');
  if (header) return { errors: [header], warnings: [] };
  for (const key of ['releaseVersion', 'paramsHash', 'quoteId', 'planDigest', 'expiresAt']) {
    if (!text(value[key])) errors.push(`hostConsent.${key} 缺失`);
  }
  if (value.result !== 'allowed') errors.push(`hostConsent.result 须为 allowed（denied/expired/mismatch 均拒绝，当前 ${value.result}）`);
  return { errors, warnings: [] };
}

function verifyEpsEvidence(value) {
  const errors = [];
  const header = shape(value, 'epsEvidence');
  if (header) return { errors: [header], warnings: [] };
  if (!text(value.requestedAt)) errors.push('epsEvidence.requestedAt 缺失');
  if (!own(value, 'headers') && !own(value, 'httpStatus')) errors.push('epsEvidence 需要 headers 或 httpStatus');
  return { errors, warnings: [] };
}

function verifyFlavorEvidence(value) {
  const errors = [];
  const header = shape(value, 'flavorEvidence');
  if (header) return { errors: [header], warnings: [] };
  if (!text(value.requestedAt)) errors.push('flavorEvidence.requestedAt 缺失');
  if (!own(value, 'flavorId') && !own(value, 'availability') && !own(value, 'availabilityZones')) {
    errors.push('flavorEvidence 需要 flavorId/availability/availabilityZones 之一');
  }
  return { errors, warnings: [] };
}

function verifyCidrEvidence(value) {
  const errors = [];
  const header = shape(value, 'cidrEvidence');
  if (header) return { errors: [header], warnings: [] };
  if (!text(value.requestedAt)) errors.push('cidrEvidence.requestedAt 缺失');
  if (!own(value, 'plannedCidrs') && !own(value, 'existingCidrs') && !own(value, 'overlap')) {
    errors.push('cidrEvidence 需要 plannedCidrs/existingCidrs/overlap 之一');
  }
  return { errors, warnings: [] };
}

/**
 * 本地校验真实交付证据的形状与一致性；不联网、不模拟部署成功。
 * 返回 { ok, sections, errors, warnings }：errors 为空则 ok=true，未知状态只降级为 warning。
 */
export function verifyHostContract(evidence) {
  const input = evidence && typeof evidence === 'object' && !Array.isArray(evidence) ? evidence : {};
  const sections = {};
  const errors = [];
  const warnings = [];
  const register = (name, result) => {
    sections[name] = { ok: result.errors.length === 0, errors: result.errors, warnings: result.warnings };
    errors.push(...result.errors);
    warnings.push(...result.warnings);
  };
  register('isolatedTest', verifyIsolatedTest(input.isolatedTest));
  register('rfsEvents', verifyRfsEvents(input.rfsEvents));
  register('healthCheck', verifyHealthCheck(input.healthCheck));
  register('hostConsent', verifyHostConsent(input.hostConsent));
  register('epsEvidence', verifyEpsEvidence(input.epsEvidence));
  register('flavorEvidence', verifyFlavorEvidence(input.flavorEvidence));
  register('cidrEvidence', verifyCidrEvidence(input.cidrEvidence));
  return { ok: errors.length === 0, sections, errors, warnings };
}

const invokedPath = process.argv[1] ? pathToFileURL(process.argv[1]).href : '';
if (import.meta.url === invokedPath) {
  const raw = process.argv[2] ? readFileSync(process.argv[2], 'utf8') : readFileSync(0, 'utf8');
  const result = verifyHostContract(JSON.parse(raw));
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  if (!result.ok) process.exitCode = 1;
}
