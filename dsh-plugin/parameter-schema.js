/** Mask marker used when a secret value is set; never the original credential. */
export const SECRET_MASK = '********';

const isSecret = (field) => field?.type === 'secret';

/** Validate registered scalar form parameters, including sensitive text. */
export function parameterValueAllowed(field, value) {
  if (!field) return false;
  if (isSecret(field)) {
    if (value == null || value === '') return field.required !== true;
    if (typeof value !== 'string') return false;
    const min = Number.isInteger(field.minLength) ? field.minLength : 0;
    const max = Number.isInteger(field.maxLength) ? field.maxLength : 128;
    if (value.length < min || value.length > max) return false;
    // Printable ASCII only (no control characters); aligned with Terraform [[:print:]].
    return /^[\x20-\x7e]+$/.test(value);
  }
  if (field.type !== 'text') return Array.isArray(field.options) && field.options.includes(value);
  if (value == null || value === '') return field.required !== true;
  if (typeof value !== 'string' || value.length > (field.maxLength || 128) || /[\x00-\x1f\x7f]/.test(value)) return false;
  try { return !field.pattern || new RegExp(field.pattern).test(value); }
  catch { return false; }
}

/** Replace sensitive config values before a view is rendered or sent to a caller. */
export function redactConfig(schema, config) {
  if (!config || typeof config !== 'object') return config;
  const out = {};
  for (const [key, value] of Object.entries(config)) {
    out[key] = isSecret(schema?.[key]) ? (value == null || value === '' ? '' : SECRET_MASK) : value;
  }
  return out;
}

/** Mask a single value when logging, tracing or writing an error message. */
export function redactValue(schema, key, value) {
  return isSecret(schema?.[key]) ? SECRET_MASK : value;
}

/**
 * 与产品原型对齐的面板短标签。未知键回退到 Terraform 变量描述的首句，再回退到变量名。
 * 覆盖产品原型及华为云常见变量命名，保证面板呈现干净的中文短语而非模板全文描述。
 */
const FIELD_LABELS = {
  region: '区域', billing: '计费模式', spec: '云服务器规格', disk: '系统盘', band: '公网带宽', term: '购买时长',
  ecs_name: '云服务器名称', ecs_flavor: '云服务器规格', ecs_flavor_id: '云服务器规格', system_disk_size: '系统盘大小',
  bandwidth_size: '弹性公网带宽', eip_size: '公网带宽', eip_charge_mode: 'EIP 计费模式',
  charging_mode: '计费模式', charging_unit: '订购周期类型', charging_period: '订购周期',
  ecs_password: 'ECS 登录密码', admin_password: '实例登录密码', vpc_name: 'VPC 名称', security_group_name: '安全组名称',
  enterprise_project_id: '企业项目', icmp_source_cidr: 'ICMP 来源网段'
};

const headOf = (text) => String(text || '').trim().split(/[，。]/)[0].trim();

export function fieldLabel(name, description) {
  if (FIELD_LABELS[name]) return FIELD_LABELS[name];
  const head = headOf(description);
  return head || String(name);
}

/**
 * 面板辅助说明：取 Terraform 变量描述去掉首句后的约束说明部分（避免与短标签重复），
 * 并做合理长度上限，前端再以两行省略展示、悬停看全文。
 */
export function fieldHelp(name, description) {
  const s = String(description || '').trim();
  if (!s) return null;
  const head = s.split(/[，。]/)[0];
  const rest = head && s.startsWith(head) ? s.slice(head.length).replace(/^[，。]\s*/, '') : s;
  if (!rest) return null;
  return rest.length > 200 ? rest.slice(0, 199) + '…' : rest;
}
