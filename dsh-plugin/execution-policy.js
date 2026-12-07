import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const terraformWrites = new Set(['terraform_apply', 'terraform_destroy']);
const requiredPrecheckItems = [
  'iam_project', 'iam_auth_scope', 'ecs_quota', 'vpc_quota', 'vpc_quota_v3', 'ims_image_quota',
  'flavor_sellable', 'image_usable', 'eip_bandwidth_limit', 'name_conflict', 'cidr_conflict',
  'eps_scope', 'template_plan'
];
const sha256 = (content) => createHash('sha256').update(content).digest('hex');
const checkError = (code, message) => [{ code, message, advice: '重新执行 solution_workbench action=precheck。' }];

export function fixedPrecheckErrors(session, doc, ttlMinutes, now = Date.now()) {
  if (!doc) return checkError('PRECHECKS_REQUIRED', '缺少当前固定方案的真实预检记录。');
  if (doc.precheck_version !== 1 || doc.session_id !== session.id || doc.solution_id !== session.release.id
    || doc.release_version !== session.release.version || doc.config_version !== session.configVersion
    || doc.plan_digest !== session.release.checksum) {
    return checkError('PRECHECKS_STALE', '预检记录与当前方案、会话或配置版本不一致。');
  }
  const checkedAt = Date.parse(doc.checked_at);
  if (!Number.isFinite(checkedAt) || checkedAt > now || now - checkedAt > ttlMinutes * 60_000) {
    return checkError('PRECHECKS_STALE', '预检记录已过期或缺少有效检查时间。');
  }
  if (!doc.project_id || !doc.region || !Array.isArray(doc.items)) {
    return checkError('PRECHECKS_INVALID', '预检缺少云项目、区域或检查结果。');
  }
  const byName = new Map(doc.items.map((item) => [item?.item, item]));
  if (byName.size !== doc.items.length || !requiredPrecheckItems.every((item) => byName.has(item))) {
    return checkError('PRECHECKS_INVALID', '预检记录有缺项或重复项。');
  }
  const blocked = doc.items.filter((item) => item?.status !== 'pass').map((item) => item?.item);
  if (doc.all_known !== true || doc.all_pass !== true || blocked.length) {
    return checkError('PRECHECKS_INVALID', '预检有未知或未通过的检查' + (blocked.length ? '（' + blocked.join('、') + '）' : '') + '。');
  }
  return [];
}

export function fixedWorkspacePath(root, session) {
  return path.resolve(root, session.id, 'config-' + session.configVersion);
}

/** Fail-closed Host tool guard for a session bound to a preview-only release. */
export function previewOnlyExecutionGuard(engine) {
  return (execution) => {
    const session = engine.boundSession(execution?.agent?.id);
    if (!session?.release?.previewOnly) return undefined;
    const name = String(execution?.name || '').replace(/^aishell__/, '').toLowerCase();
    if (terraformWrites.has(name)) {
      return `方案 ${session.release.id}@${session.release.version} 标记为仅预览，Host 策略已阻止 ${name}。`;
    }
    if (name === 'openapi_request') {
      const method = String(execution.arguments?.method || 'GET').toUpperCase();
      if (!['GET', 'HEAD'].includes(method)) {
        return `方案 ${session.release.id}@${session.release.version} 标记为仅预览，Host 策略已阻止 OpenAPI ${method} 写请求。`;
      }
    }
    return undefined;
  };
}

/** Keep secret-bearing Terraform files out of Agent tool results for bound releases. */
export function sensitiveFileReadGuard(engine) {
  return (execution) => {
    const session = engine.boundSession(execution?.agent?.id);
    if (!session?.release) return undefined;
    const name = String(execution?.name || '').toLowerCase();
    if (/terraform_(?:init|plan|apply|destroy|state|refresh)|price_resources|validate_design/.test(name)) return undefined;
    const args = JSON.stringify(execution?.arguments || {});
    if (/(?:solution\.auto\.tfvars(?:\.json)?|terraform\.tfvars(?:\.json)?|\.auto\.tfvars(?:\.json)?|terraform\.tfstate(?:\.backup)?|\.tfplan)(?:["\\/\s]|$)/i.test(args)) {
      return '固定方案的 Terraform 变量、状态与计划原文可能包含 ECS 密码，禁止通过 AI 文件读取或命令输出查看；请使用工作台脱敏摘要与原生 Terraform 工具的结构化结果。';
    }
    return undefined;
  };
}
