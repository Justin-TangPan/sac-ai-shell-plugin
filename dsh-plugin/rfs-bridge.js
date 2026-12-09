import { createHash, createHmac } from 'node:crypto';
import { createRfsHttpClient } from './rfs-http.js';

const sha256hex = (value) => createHash('sha256').update(value, 'utf8').digest('hex');
const hmac = (key, value) => createHmac('sha256', key).update(value, 'utf8').digest('hex');
const urlEncode = (value) => encodeURIComponent(String(value));
const compareCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function sdkTimestamp(date = new Date()) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
}

function canonicalQuery(query) {
  return Object.entries(query)
    .sort(([a], [b]) => compareCodeUnits(a, b))
    .map(([key, value]) => `${urlEncode(key)}=${urlEncode(value)}`)
    .join('&');
}

function signSdkRequest({ method, url, body = '', credentials, date = new Date() }) {
  const parsed = new URL(url);
  const timestamp = sdkTimestamp(date);
  const query = Object.fromEntries(parsed.searchParams.entries());
  const canonicalUri = '/' + parsed.pathname.split('/').filter(Boolean).map(urlEncode).join('/') + '/';
  const hasToken = credentials.securityToken !== undefined;
  const signedHeaders = hasToken ? 'host;x-sdk-date;x-security-token' : 'host;x-sdk-date';
  const canonicalHeaders = hasToken
    ? `host:${parsed.host}\nx-sdk-date:${timestamp}\nx-security-token:${credentials.securityToken}\n`
    : `host:${parsed.host}\nx-sdk-date:${timestamp}\n`;
  const payloadHash = sha256hex(body);
  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQuery(query),
    canonicalHeaders,
    signedHeaders,
    payloadHash
  ].join('\n');
  const stringToSign = `SDK-HMAC-SHA256\n${timestamp}\n${sha256hex(canonicalRequest)}`;
  const signature = hmac(credentials.sk, stringToSign);
  return {
    host: parsed.host,
    'x-sdk-date': timestamp,
    Authorization: `SDK-HMAC-SHA256 Access=${credentials.ak}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    ...(hasToken ? { 'x-security-token': credentials.securityToken } : {})
  };
}

export function createSignedRfsTransport({ getCredentials, fetchImpl = globalThis.fetch, now = () => new Date() } = {}) {
  if (typeof getCredentials !== 'function' || typeof fetchImpl !== 'function') {
    throw new Error('RFS signed transport requires getCredentials and a fetch implementation.');
  }

  return async (url, request = {}) => {
    const body = request.body === undefined ? '' : String(request.body);
    const credentials = await getCredentials();
    if (!credentials?.ak || !credentials?.sk) {
      return { status: 401, json: { error_code: 'RFS_CREDENTIALS_UNAVAILABLE', error_msg: 'missing Huawei Cloud credentials' } };
    }
    const signed = signSdkRequest({
      method: request.method,
      url,
      body,
      credentials,
      date: now()
    });
    const response = await fetchImpl(url, {
      method: request.method,
      headers: {
        ...(request.headers || {}),
        'x-sdk-date': signed['x-sdk-date'],
        Authorization: signed.Authorization,
        ...(credentials.securityToken ? { 'x-security-token': credentials.securityToken } : {})
      },
      body: body || undefined
    });
    const json = await response.json().catch(() => null);
    return { status: response.status, json };
  };
}

export function createRfsBridge({
  endpoint,
  projectId,
  getCredentials,
  fetchImpl = globalThis.fetch,
  now = () => new Date(),
  retryAttempts,
  retryDelayMs
}) {
  const transport = createSignedRfsTransport({ getCredentials, fetchImpl, now });
  const client = createRfsHttpClient({ endpoint, projectId, transport, retryAttempts, retryDelayMs });

  return {
    client,
    async listStacks(options) { return client.listStacks(options); },
    async createStack(options) {
      return client.createStack(options);
    },
    async createExecutionPlan(options) {
      return client.createExecutionPlan(options);
    },
    async applyExecutionPlan(options) {
      return client.applyExecutionPlan(options);
    },
    async getStackMetadata(options) {
      return client.getStackMetadata(options);
    },
    async getExecutionPlanMetadata(options) {
      return client.getExecutionPlanMetadata(options);
    },
    async listStackEvents(options) {
      return client.listStackEvents(options);
    },
    async listStackResources(options) {
      return client.listStackResources(options);
    },
    async listStackOutputs(options) {
      return client.listStackOutputs(options);
    },
    async deleteStack(options) {
      return client.deleteStack(options);
    }
  };
}
