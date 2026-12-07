const requiredString = (value) => typeof value === 'string' && value.trim().length > 0 && value.length <= 256;
const requiredPositiveInteger = (value) => Number.isSafeInteger(value) && value > 0;

export function validateRfsPrepareIntent(intent = {}) {
  const errors = [];
  if (!requiredString(intent.sessionId)) errors.push('sessionId must be a non-empty string');
  if (!requiredString(intent.solutionId)) errors.push('solutionId must be a non-empty string');
  if (!requiredString(intent.version)) errors.push('version must be a non-empty string');
  if (!requiredPositiveInteger(intent.configVersion)) errors.push('configVersion must be a positive integer');
  if (!intent.config || typeof intent.config !== 'object' || Array.isArray(intent.config)) errors.push('config must be an object');
  return { ok: errors.length === 0, errors };
}

export function validateRfsApplyApproval(approval = {}) {
  const errors = [];
  if (!requiredString(approval.sessionId)) errors.push('sessionId must be a non-empty string');
  if (!requiredString(approval.planId)) errors.push('planId must be a non-empty string');
  if (!requiredString(approval.stackId)) errors.push('stackId must be a non-empty string');
  if (!requiredString(approval.approvalId)) errors.push('approvalId must be a non-empty string');
  if (!requiredString(approval.quoteId)) errors.push('quoteId must be a non-empty string');
  if (!requiredString(approval.quotaId)) errors.push('quotaId must be a non-empty string');
  if (!requiredString(approval.secretVersion)) errors.push('secretVersion must be a non-empty string');
  if (!requiredPositiveInteger(approval.configVersion)) errors.push('configVersion must be a positive integer');
  return { ok: errors.length === 0, errors };
}

export function validateRfsDestroyRequest(request = {}) {
  const errors = [];
  if (!requiredString(request.sessionId)) errors.push('sessionId must be a non-empty string');
  if (!requiredString(request.instanceId)) errors.push('instanceId must be a non-empty string');
  if (!requiredString(request.stackId)) errors.push('stackId must be a non-empty string');
  if (!requiredString(request.approvalId)) errors.push('approvalId must be a non-empty string');
  return { ok: errors.length === 0, errors };
}

export function validateRfsObserveRequest(request = {}) {
  const errors = [];
  if (!requiredString(request.sessionId)) errors.push('sessionId must be a non-empty string');
  if (!requiredString(request.stackId)) errors.push('stackId must be a non-empty string');
  return { ok: errors.length === 0, errors };
}
