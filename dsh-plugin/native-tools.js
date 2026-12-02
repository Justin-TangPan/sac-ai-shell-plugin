/** Normalize settled AI Shell tool responses without falling back to custom signing. */
export function nativeToolPayload(settled) {
  const value = settled?.value;
  if (value?.structuredContent != null) return value.structuredContent;
  const content = value?.content || settled?.content;
  const text = Array.isArray(content) ? content.find((part) => part?.type === 'text')?.text : null;
  if (typeof text === 'string') {
    try { return JSON.parse(text); } catch { return text; }
  }
  return value ?? null;
}

export function nativeAuthProjects(payload) {
  if (payload?.authenticated === true && Array.isArray(payload.projects)) {
    const domainId = payload.domainId ?? payload.domain_id ?? payload.domain?.id ?? payload.domain?.domain_id ?? null;
    return domainId ? { ...payload, domainId } : payload;
  }
  // aishell__auth currently exposes its project table as native tool text.
  // Parse only the explicit 32-hex project ID + region pair; never infer IDs.
  const text = typeof payload === 'string' ? payload : '';
  const projects = [...text.matchAll(/\b([a-f0-9]{32})\s+(cn-[a-z0-9-]+)\b/gi)]
    .map((match) => ({ id: match[1], name: match[2], enabled: true }));
  if (/Authenticated with Huawei Cloud/i.test(text) && projects.length) return { authenticated: true, projects };
  throw new Error('AI Shell 原生认证未返回可解析的已认证项目清单');
}

export function nativeOpenApiResponse(payload) {
  if (!payload || typeof payload !== 'object') throw new Error('AI Shell 原生 API 未返回结构化 HTTP 响应');
  const status = Number(payload.status);
  if (!Number.isFinite(status)) throw new Error('AI Shell 原生 API 响应缺少 HTTP 状态码');
  // Native tools may wrap the body as structuredContent or return it as JSON text.
  const body = payload.body ?? payload.data ?? payload.extracted ?? null;
  return { status, headers: payload.headers || {}, body };
}

/** Invoke only AI Shell's account-scoped read tools through the root DSH executor. */
export function createNativeReadTool(execute, { makeId = () => `sac-precheck-${Date.now()}-${Math.random().toString(16).slice(2)}` } = {}) {
  return async (name, args) => {
    if (typeof execute !== 'function') throw new Error('AI Shell 原生工具执行桥不可用');
    if (!['aishell__auth', 'aishell__openapi_request'].includes(name)) throw new Error('预检拒绝调用非白名单原生工具');
    if (name === 'aishell__openapi_request' && String(args?.method).toUpperCase() !== 'GET') {
      throw new Error('预检只允许通过原生 API 发起 GET');
    }
    const batch = await execute({
      calls: [{ id: makeId(), name, arguments: JSON.stringify(args) }],
      signal: new AbortController().signal
    });
    const settled = batch?.results?.[0]?.result;
    if (!settled || settled.isError) {
      const message = settled?.content?.find?.((part) => part.type === 'text')?.text || settled?.error?.message || 'AI Shell 原生工具调用失败';
      throw new Error(String(message).slice(0, 240));
    }
    const payload = nativeToolPayload(settled);
    if (name === 'aishell__auth') return nativeAuthProjects(payload);
    return nativeOpenApiResponse(payload);
  };
}
