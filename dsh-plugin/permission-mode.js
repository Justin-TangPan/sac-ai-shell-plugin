export const PERMISSION_ROUTE = 'api/aishell/permission';

export async function readPermissionMode(sessionId, fetchImpl = fetch) {
  if (!sessionId) return null;
  const response = await fetchImpl(`${PERMISSION_ROUTE}?session=${encodeURIComponent(sessionId)}`);
  if (!response.ok) return null;
  const value = await response.json();
  return value?.mode === 'read_only' || value?.mode === 'read_write' ? value.mode : null;
}

export const PERMISSION_TEXT = {
  read_only: '当前会话：只读',
  read_write: '当前会话：读写'
};

export function permissionText(mode) {
  return PERMISSION_TEXT[mode] || '当前会话：权限未知';
}
