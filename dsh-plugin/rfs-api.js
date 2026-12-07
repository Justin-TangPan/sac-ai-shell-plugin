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

export function rfsGetStackMetadataUrl(endpoint, projectId, stackName) {
  return `${endpoint}/${RFS_API_VERSION}/${projectId}/stacks/${encodeURIComponent(stackName)}/metadata`;
}

export function rfsListStackEventsUrl(endpoint, projectId, stackName) {
  return `${endpoint}/${RFS_API_VERSION}/${projectId}/stacks/${encodeURIComponent(stackName)}/events`;
}

export function rfsListStackResourcesUrl(endpoint, projectId, stackName) {
  return `${endpoint}/${RFS_API_VERSION}/${projectId}/stacks/${encodeURIComponent(stackName)}/resources`;
}

export function rfsListStackOutputsUrl(endpoint, projectId, stackName) {
  return `${endpoint}/${RFS_API_VERSION}/${projectId}/stacks/${encodeURIComponent(stackName)}/outputs`;
}

export function rfsGetExecutionPlanMetadataUrl(endpoint, projectId, stackName, executionPlanName) {
  return `${endpoint}/${RFS_API_VERSION}/${projectId}/stacks/${encodeURIComponent(stackName)}/execution-plans/${encodeURIComponent(executionPlanName)}/metadata`;
}

export function rfsDeleteStackUrl(endpoint, projectId, stackName) {
  return `${endpoint}/${RFS_API_VERSION}/${projectId}/stacks/${encodeURIComponent(stackName)}`;
}

export function withRfsQuery(url, query = {}) {
  const params = new URLSearchParams();
  if (query.stackId !== undefined) params.set('stack_id', query.stackId);
  if (query.executionPlanId !== undefined) params.set('execution_plan_id', query.executionPlanId);
  if (query.deploymentId !== undefined) params.set('deployment_id', query.deploymentId);
  if (query.marker !== undefined) params.set('marker', query.marker);
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  const encoded = params.toString();
  return encoded ? `${url}?${encoded}` : url;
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
      'Content-Type': 'application/json; charset=utf-8',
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
      'Content-Type': 'application/json; charset=utf-8',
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
      'Content-Type': 'application/json; charset=utf-8',
      ...(clientRequestId ? { 'Client-Request-Id': clientRequestId } : {})
    },
    body
  };
}

export function buildRfsGetStackMetadataRequest({ clientRequestId }) {
  return {
    method: 'GET',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...(clientRequestId ? { 'Client-Request-Id': clientRequestId } : {})
    }
  };
}

export function buildRfsGetExecutionPlanMetadataRequest({ clientRequestId }) {
  return {
    method: 'GET',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...(clientRequestId ? { 'Client-Request-Id': clientRequestId } : {})
    }
  };
}

export function buildRfsListStackEventsRequest({ clientRequestId, filter, field }) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    ...(clientRequestId ? { 'Client-Request-Id': clientRequestId } : {})
  };
  const request = { method: 'GET', headers };
  if (filter !== undefined) request.filter = filter;
  if (field !== undefined) request.field = field;
  return request;
}

export function buildRfsListStackResourcesRequest({ clientRequestId }) {
  return {
    method: 'GET',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...(clientRequestId ? { 'Client-Request-Id': clientRequestId } : {})
    }
  };
}

export function buildRfsListStackOutputsRequest({ clientRequestId }) {
  return {
    method: 'GET',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...(clientRequestId ? { 'Client-Request-Id': clientRequestId } : {})
    }
  };
}

export function buildRfsDeleteStackRequest({ stackId, clientRequestId }) {
  const request = {
    method: 'DELETE',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...(clientRequestId ? { 'Client-Request-Id': clientRequestId } : {})
    }
  };
  if (stackId !== undefined) request.stackId = stackId;
  return request;
}
