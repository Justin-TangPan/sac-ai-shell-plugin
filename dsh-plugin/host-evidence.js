import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const readJson = async (file) => JSON.parse(await fs.readFile(file, 'utf8'));
const normalizeDigest = (value) => {
  const digest = typeof value === 'string' ? value.replace(/^sha256:/, '') : '';
  return /^[0-9a-f]{64}$/.test(digest) ? digest : null;
};
const amount = (value) => (typeof value === 'number' || (typeof value === 'string' && value.trim()))
  && Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null;
const isWithin = (root, target) => {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
};

/**
 * Read only the AI Shell native deployment evidence for the currently bound
 * fixed solution session. Never exposes account identifiers or arbitrary file
 * contents; the manifest and template digest must match the immutable release.
 */
export async function readHostDeploymentEvidence({ deploymentsRoot, session, release }) {
  if (!deploymentsRoot || !session?.id || !release?.id || !release?.version) {
    return { available: false, status: 'unavailable', warnings: [] };
  }

  try {
    const root = await fs.realpath(path.resolve(deploymentsRoot));
    const candidate = path.resolve(root, String(session.id), `config-${Number(session.configVersion || 1)}`);
    if (!isWithin(root, candidate)) return { available: false, status: 'invalid-path', warnings: [] };
    const workspace = await fs.realpath(candidate);
    if (!isWithin(root, workspace)) return { available: false, status: 'invalid-path', warnings: [] };

    const [manifest, deployment] = await Promise.all([
      readJson(path.join(workspace, 'solution-manifest.json')),
      readJson(path.join(workspace, '.deployment.json'))
    ]);
    if (deployment.created_with !== 'aishell-deploy'
      || manifest.sessionId !== session.id
      || manifest.solutionId !== release.id
      || manifest.version !== release.version
      || Number(manifest.configVersion) !== Number(session.configVersion || 1)
      || !Array.isArray(manifest.templateFiles)
      || manifest.templateFiles.length !== 1) {
      return { available: false, status: 'identity-mismatch', warnings: [] };
    }

    const templateName = manifest.templateFiles[0];
    if (typeof templateName !== 'string' || path.basename(templateName) !== templateName || !/\.tf(?:\.json)?$/.test(templateName)) {
      return { available: false, status: 'invalid-manifest', warnings: [] };
    }
    const files = await fs.readdir(workspace, { withFileTypes: true });
    if (!files.some((file) => file.name === templateName && file.isFile())) {
      return { available: false, status: 'invalid-manifest', warnings: [] };
    }
    const template = await fs.readFile(path.join(workspace, templateName));
    if (sha256(template) !== manifest.checksum || (release.checksum && manifest.checksum !== release.checksum)) {
      return { available: false, status: 'template-digest-mismatch', warnings: [] };
    }

    const [cost, planStat, prechecksDoc, terraformState] = await Promise.all([
      readJson(path.join(workspace, 'cost.json')).catch(() => null),
      fs.stat(path.join(workspace, 'plan.tfplan')).catch(() => null),
      readJson(path.join(workspace, 'prechecks.json')).catch(() => null),
      readJson(path.join(workspace, 'terraform.tfstate')).catch(() => null)
    ]);
    const hostStatus = deployment.status || {};
    const planCheck = hostStatus.plan_check || null;
    const designCheck = hostStatus.design_check || null;
    const warnings = [];
    if (designCheck && designCheck.ok !== true) warnings.push('模板设计校验未记录为通过；需查看校验诊断。');

    const variablesFile = 'solution.auto.tfvars.json';
    const unexpectedFile = files.some(({ name }) => (name !== templateName && /\.tf(?:\.json)?$/.test(name))
      || (name !== variablesFile && /^(?:terraform\.tfvars(?:\.json)?|.+\.auto\.tfvars(?:\.json)?)$/.test(name)));
    const hasVerifiedVariables = files.some((file) => file.name === variablesFile && file.isFile());
    const variablesPath = path.join(workspace, variablesFile);
    const variables = hasVerifiedVariables ? await fs.readFile(variablesPath) : null;
    const variablesStat = variables ? await fs.stat(variablesPath) : null;
    const variablesMatch = !!variables && sha256(variables) === manifest.variablesChecksum;
    const configurationVerified = !unexpectedFile && variablesMatch;
    if (unexpectedFile) warnings.push('固定方案工作区含额外 Terraform 配置或自动变量文件。');
    if (!variablesMatch) warnings.push('当前工作区参数文件缺失或摘要未核实；请重新准备工作区并生成计划。');

    // Published fixed solutions use a closed root module. DSH hashes each root
    // configuration as UTF-8, then hashes the path and digest concatenation.
    const currentHash = sha256(templateName + sha256(template.toString('utf8')));
    const costHash = normalizeDigest(cost?.tf_hash);
    const planHash = normalizeDigest(planCheck?.tf_hash);
    const planCurrent = !!planStat?.isFile() && configurationVerified && planHash === currentHash
      && variablesStat.mtimeMs <= planStat.mtimeMs;
    if (planCheck && !planCurrent) warnings.push('无法确认已保存的部署计划属于当前配置；请重新生成计划与报价。');
    const costMatchesPlan = !!costHash && !!planHash && costHash === planHash;
    if (cost && !costMatchesPlan) warnings.push('报价与部署计划的模板摘要不一致。');

    const costItems = Array.isArray(cost?.items) ? cost.items : [];
    const unpriced = Array.isArray(cost?.unpriced) ? cost.unpriced : [];
    const inlineSystemDisk = /\bsystem_disk_(?:type|size)(?:\s*=|"\s*:)/.test(template.toString('utf8'));
    const diskCoverage = inlineSystemDisk ? 'unverified' : 'not-applicable';
    if (inlineSystemDisk) {
      warnings.push('模板含内嵌系统盘；当前报价未包含该系统盘费用，金额按已计价小计显示。');
    }
    if (unpriced.length) warnings.push(`报价文件仍有 ${unpriced.length} 项未计价资源。`);
    const prechecksCurrent = !!prechecksDoc
      && prechecksDoc.session_id === session.id
      && prechecksDoc.solution_id === release.id
      && prechecksDoc.release_version === release.version
      && Number(prechecksDoc.config_version) === Number(session.configVersion || 1)
      && prechecksDoc.plan_digest === manifest.checksum;
    if (prechecksDoc && !prechecksCurrent) warnings.push('预检记录与当前方案版本/配置摘要不一致，已忽略；请重新执行预检。');
    const currentPrechecks = prechecksCurrent ? prechecksDoc : null;
    const pcUnknown = (currentPrechecks?.items || []).filter((x) => x?.status === 'unknown').map((x) => x?.item);
    const pcFailed = (currentPrechecks?.items || []).filter((x) => x?.status === 'fail').map((x) => x?.item);
    const epsDeclarationOnly = (currentPrechecks?.items || []).some((x) => x?.item === 'eps_scope' && x?.status === 'pass' && String(x?.api || '').includes('(declared)'));
    const epsVerified = (currentPrechecks?.items || []).some((x) => x?.item === 'eps_scope' && x?.status === 'pass' && !String(x?.api || '').includes('(declared)'));
    if (epsDeclarationOnly) warnings.push('EPS 项仅记录为客户接受账号默认项目的声明，未核验项目 ID、权限或资源归属。');
    const quotaScope = currentPrechecks?.scope === 'quota';
    if (currentPrechecks && pcUnknown.length) warnings.push(`存在 ${pcUnknown.length} 项未知${quotaScope ? '资源配额检查' : '预检'}（${pcUnknown.join('、')}），未知即禁止部署。`);
    if (currentPrechecks && pcFailed.length) warnings.push(`存在 ${pcFailed.length} 项未通过${quotaScope ? '资源配额检查' : '预检'}（${pcFailed.join('、')}）。`);

    const pricedAt = typeof cost?.priced_at === 'string' ? cost.priced_at : null;
    const total = amount(cost?.total_monthly);
    const quoteAfterPlan = Number.isFinite(Date.parse(pricedAt)) && Date.parse(pricedAt) >= Date.parse(planCheck?.planned_at);
    const quoteHasPrices = costItems.length ? costItems.every((item) => amount(item?.monthly) !== null) : cost?.nothing_billable === true && total === 0;
    // State is a deployment inventory, not a live health or monitoring result.
    // Never expose raw resource attributes or sensitive outputs to the panel.
    const stateResources = (Array.isArray(terraformState?.resources) ? terraformState.resources : [])
      .filter((resource) => resource.mode === 'managed' && Array.isArray(resource.instances) && resource.instances.length)
      .flatMap((resource) => resource.instances.map((instance) => ({
        address: `${resource.module ? resource.module + '.' : ''}${resource.type}.${resource.name}${instance.index_key === undefined ? '' : '[' + JSON.stringify(instance.index_key) + ']'}`,
        type: String(resource.type), id: typeof instance.attributes?.id === 'string' ? instance.attributes.id : null
      })));
    const output = terraformState?.outputs?.[release.output];
    const accessUrl = output?.sensitive !== true && typeof output?.value === 'string' && /^https?:\/\/[^\s]+$/.test(output.value)
      ? output.value : null;
    const instructions = Object.fromEntries(['access_instructions', 'initialization_instructions', 'operations_instructions']
      .flatMap((key) => {
        const item = terraformState?.outputs?.[key];
        return item && item.sensitive !== true && typeof item.value === 'string' && item.value.length <= 5000
          ? [[key, item.value]] : [];
      }));
    if (cost && !quoteAfterPlan) warnings.push('报价时间未核实或早于当前部署计划；请重新询价。');
    if (cost && (!quoteHasPrices || total === null || !Array.isArray(cost.unpriced))) warnings.push('报价文件缺少有效的金额或费用明细。');
    return {
      available: true,
      status: 'verified',
      solutionId: manifest.solutionId,
      version: manifest.version,
      configVersion: Number(manifest.configVersion),
      templateDigestVerified: true,
      deployment: {
        applied: hostStatus.applied === true && stateResources.length > 0,
        destroyed: hostStatus.destroyed === true && Array.isArray(terraformState?.resources) && stateResources.length === 0,
        source: 'terraform-state', resourceCount: stateResources.length, resources: stateResources, accessUrl,
        lastOperation: String(hostStatus.last_operation || ''), lastOperationAt: hostStatus.last_operation_at || null,
        health: 'unknown', instructions
      },
      designCheck: designCheck ? { ok: designCheck.ok === true, checkedAt: designCheck.checked_at || null } : null,
      plan: planStat?.isFile() ? {
        saved: true,
        current: planCurrent,
        actions: planCheck?.actions && {
          create: Number(planCheck.actions.create || 0),
          change: Number(planCheck.actions.change || 0),
          destroy: Number(planCheck.actions.destroy || 0)
        },
        plannedAt: planCheck?.planned_at || null
      } : { saved: false, current: false, actions: null, plannedAt: null },
      quote: cost && total !== null ? {
        currency: String(cost.currency || 'CNY'),
        period: String(cost.period || 'month'),
        totalMonthly: total,
        pricedAt,
        items: costItems.filter((item) => item && typeof item === 'object').map((item) => ({
          address: String(item.address || item.type || 'unknown'),
          monthly: amount(item.monthly),
          currency: String(item.currency || cost.currency || 'CNY')
        })),
        unpriced: unpriced.map((item) => typeof item === 'string' ? item : String(item?.address || item?.type || 'unknown')),
        complete: Array.isArray(cost.unpriced) && unpriced.length === 0 && diskCoverage !== 'unverified'
          && planCurrent && costMatchesPlan && quoteAfterPlan && quoteHasPrices,
        costMatchesPlan,
        diskCoverage
      } : null,
      prechecks: currentPrechecks ? {
        scope: currentPrechecks.scope || 'full',
        items: currentPrechecks.items || [],
        checkedAt: currentPrechecks.checked_at || null,
        allKnown: currentPrechecks.all_known !== false,
        allPass: currentPrechecks.all_pass === true,
        unknownItems: pcUnknown,
        failItems: pcFailed,
        epsDeclarationOnly,
        epsVerified
      } : null,
      prechecksStale: !!prechecksDoc && !prechecksCurrent,
      warnings
    };
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
      return { available: false, status: 'not-created', warnings: [] };
    }
    return { available: false, status: 'unreadable', warnings: [String(error?.message || error)] };
  }
}
