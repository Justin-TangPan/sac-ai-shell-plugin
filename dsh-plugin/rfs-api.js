export const RFS_API_VERSION = 'v1';

export function rfsCreateStackUrl(endpoint, projectId) {
  return `${endpoint}/${RFS_API_VERSION}/${projectId}/stacks`;
}

export function rfsCreateExecutionPlanUrl(endpoint, projectId, stackName) {
  return `${endpoint}/${RFS_API_VERSION}/${projectId}/stacks/${encodeURIComponent(stackName)}/execution-plans`;
}

export function rfsApplyExecutionPlanUrl(endpoint, projectId, stackName, executionPlanName) {
  return `${endpoint}/${RFS_API_VERSION}/${projectId}/stacks/${encodeURIComponent(stackName)}/execution-plans/${encodeURIComponent(executionPlanName)}`;
}

export function buildRfsCreateStackRequest({ stackName, templateBody, varsStructure, agencies, description, enableDeletionProtection, clientRequestId }) {
  const body = { stack_name: stackName };
  if (templateBody !== undefined) body.template_body = templateBody;
  if (varsStructure !== undefined) body.vars_structure = varsStructure;
  if (agencies !== undefined) body.agencies = agencies;
  if (description !== undefined) body.description = description;
  if (enableDeletionProtection !== undefined) body.enable_deletion_protection = enableDeletionProtection;
  return {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(clientRequestId ? { 'Client-Request-Id': clientRequestId } : {})
    },
    body
  };
}

export function buildRfsCreateExecutionPlanRequest({ executionPlanName, templateBody, varsStructure, clientRequestId }) {
  const body = { execution_plan_name: executionPlanName };
  if (templateBody !== undefined) body.template_body = templateBody;
  if (varsStructure !== undefined) body.vars_structure = varsStructure;
  return {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(clientRequestId ? { 'Client-Request-Id': clientRequestId } : {})
    },
    body
  };
}

export function buildRfsApplyExecutionPlanRequest({ stackId, executionPlanId, clientRequestId }) {
  const body = {};
  if (stackId !== undefined) body.stack_id = stackId;
  if (executionPlanId !== undefined) body.execution_plan_id = executionPlanId;
  return {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(clientRequestId ? { 'Client-Request-Id': clientRequestId } : {})
    },
    body
  };
}
