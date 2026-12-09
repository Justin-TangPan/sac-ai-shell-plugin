import {
  buildRfsApplyExecutionPlanRequest,
  buildRfsCreateExecutionPlanRequest,
  buildRfsCreateStackRequest,
  buildRfsDeleteStackRequest,
  buildRfsGetExecutionPlanMetadataRequest,
  buildRfsGetStackMetadataRequest,
  buildRfsListStackEventsRequest,
  buildRfsListStackResourcesRequest,
  buildRfsListStackOutputsRequest,
  rfsApplyExecutionPlanUrl,
  rfsCreateExecutionPlanUrl,
  rfsCreateStackUrl,
  rfsDeleteStackUrl,
  rfsGetExecutionPlanMetadataUrl,
  rfsGetStackMetadataUrl,
  rfsListStackEventsUrl,
  rfsListStackResourcesUrl,
  rfsListStackOutputsUrl,
  withRfsQuery
} from './rfs-api.js';

const successStatuses = {
  listStacks: [200],
  createStack: [201],
  createExecutionPlan: [202],
  applyExecutionPlan: [202],
  getStackMetadata: [200],
  getExecutionPlanMetadata: [200],
  listStackEvents: [200],
  listStackResources: [200],
  listStackOutputs: [200],
  deleteStack: [202]
};

export function createRfsHttpClient({
  endpoint,
  projectId,
  transport = globalThis.fetch,
  retryAttempts = 3,
  retryDelayMs = 250
} = {}) {
  if (!endpoint || !projectId || typeof transport !== 'function') {
    throw new Error('RFS HTTP client requires endpoint, projectId and a transport function.');
  }

  const transientStatuses = new Set([408, 429, 500, 502, 503, 504]);

  const isRetryable = (result, method) => result.error.code === 'RFS_TRANSPORT_ERROR'
    ? method !== 'POST'
    : transientStatuses.has(result.error.status);

  const invoke = async (operation, url, request) => {
    let lastResult;
    for (let attempt = 0; attempt < retryAttempts; attempt++) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      const result = await invokeOnce(operation, url, request);
      if (result.ok || !isRetryable(result, request.method || 'GET')) {
        return result;
      }
      lastResult = result;
    }
    return lastResult;
  };

  const invokeOnce = async (operation, url, request) => {
    let response;
    try {
      response = await transport(url, {
        ...request,
        body: request.body === undefined ? undefined : JSON.stringify(request.body)
      });
    } catch (error) {
      return {
        ok: false,
        error: {
          code: 'RFS_TRANSPORT_ERROR',
          message: error?.message || 'RFS 请求传输失败。'
        }
      };
    }
    if (!successStatuses[operation].includes(response.status)) {
      return {
        ok: false,
        error: {
          code: 'RFS_HTTP_ERROR',
          message: `RFS ${operation} 请求失败，状态码 ${response.status}。${JSON.stringify(response.json || null).slice(0, 500)}`,
          status: response.status,
          body: response.json || null
        }
      };
    }
    return { ok: true, data: response.json || null };
  };

  return {
    async listStacks({ marker, limit, clientRequestId } = {}) {
      return invoke('listStacks', withRfsQuery(rfsCreateStackUrl(endpoint, projectId), { marker, limit }), buildRfsListStackEventsRequest({ clientRequestId }));
    },
    async createStack(options = {}) {
      return invoke('createStack', rfsCreateStackUrl(endpoint, projectId), buildRfsCreateStackRequest(options));
    },
    async createExecutionPlan({ stackName, ...options } = {}) {
      return invoke('createExecutionPlan', rfsCreateExecutionPlanUrl(endpoint, projectId, stackName), buildRfsCreateExecutionPlanRequest(options));
    },
    async applyExecutionPlan({ stackName, executionPlanName, ...options } = {}) {
      return invoke('applyExecutionPlan', rfsApplyExecutionPlanUrl(endpoint, projectId, stackName, executionPlanName), buildRfsApplyExecutionPlanRequest(options));
    },
    async getStackMetadata({ stackName, stackId, clientRequestId } = {}) {
      return invoke('getStackMetadata', withRfsQuery(rfsGetStackMetadataUrl(endpoint, projectId, stackName), { stackId }), buildRfsGetStackMetadataRequest({ clientRequestId }));
    },
    async getExecutionPlanMetadata({ stackName, executionPlanName, stackId, executionPlanId, clientRequestId } = {}) {
      return invoke(
        'getExecutionPlanMetadata',
        withRfsQuery(rfsGetExecutionPlanMetadataUrl(endpoint, projectId, stackName, executionPlanName), { stackId, executionPlanId }),
        buildRfsGetExecutionPlanMetadataRequest({ clientRequestId })
      );
    },
    async listStackEvents({ stackName, stackId, deploymentId, marker, limit, filter, field, clientRequestId } = {}) {
      return invoke('listStackEvents', withRfsQuery(rfsListStackEventsUrl(endpoint, projectId, stackName), { stackId, deploymentId, marker, limit }), buildRfsListStackEventsRequest({ clientRequestId, filter, field }));
    },
    async listStackResources({ stackName, stackId, marker, limit, clientRequestId } = {}) {
      return invoke('listStackResources', withRfsQuery(rfsListStackResourcesUrl(endpoint, projectId, stackName), { stackId, marker, limit }), buildRfsListStackResourcesRequest({ clientRequestId }));
    },
    async listStackOutputs({ stackName, stackId, marker, limit, clientRequestId } = {}) {
      return invoke('listStackOutputs', withRfsQuery(rfsListStackOutputsUrl(endpoint, projectId, stackName), { stackId, marker, limit }), buildRfsListStackOutputsRequest({ clientRequestId }));
    },
    async deleteStack({ stackName, stackId, clientRequestId } = {}) {
      return invoke('deleteStack', withRfsQuery(rfsDeleteStackUrl(endpoint, projectId, stackName), { stackId }), buildRfsDeleteStackRequest({ stackId, clientRequestId }));
    }
  };
}
