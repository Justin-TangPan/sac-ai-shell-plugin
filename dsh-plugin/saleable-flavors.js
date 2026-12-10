// The published Terraform template accepts these IDs. Keep this filter in sync
// with its validation without editing the template itself.
const TEMPLATE_FLAVOR_ID = /^(?:[a-z][a-z0-9]{0,3}\.(?:x|[1-9][0-9]?x)large\.[1-9][0-9]?|x1\.(?:[1-9]|1[0-6])u\.(?:[1-9][0-9]?|1[0-2][0-8])g)$/;

export function templateAcceptsFlavor(id) {
  return TEMPLATE_FLAVOR_ID.test(String(id || ''));
}

function azStatus(extra, targetAz) {
  const regional = String(extra['cond:operation:status'] || 'normal').toLowerCase();
  const raw = extra['cond:operation:az'];
  if (!raw) return regional;
  if (!targetAz) return null;
  const matches = String(raw).split(',').map((part) => /^\s*([a-z0-9-]+)\(([a-z_]+)\)\s*$/i.exec(part));
  if (matches.some((match) => !match)) return null;
  const selected = matches.find((match) => match[1] === targetAz);
  return selected ? selected[2].toLowerCase() : regional;
}

export function commercialFlavor(flavor, billingMode, targetAz = null) {
  if (!flavor || !templateAcceptsFlavor(flavor.id)) return false;
  if (flavor['OS-FLV-DISABLED:disabled'] === true || flavor['os-flavor-access:is_public'] === false) return false;
  const extra = flavor.os_extra_specs || {};
  const status = azStatus(extra, targetAz);
  if (!['normal', 'promotion'].includes(status)) return false;
  // These constraints require a different purchase path or a privileged role.
  if (extra['cond:operation:roles']) return false;
  const charge = String(extra['cond:operation:charge'] || '').toLowerCase();
  if (charge && charge !== (billingMode === 'prePaid' ? 'period' : 'demand')) return false;
  const vcpus = Number(flavor.vcpus);
  const memoryGb = Number(flavor.ram ?? flavor.memory) / 1024;
  return Number.isFinite(vcpus) && vcpus > 0 && Number.isFinite(memoryGb) && memoryGb > 0;
}

export function intersectSaleableFlavors(azResults, billingMode, zones = []) {
  if (!Array.isArray(azResults) || !azResults.length) return [];
  const first = azResults[0].filter((flavor) => commercialFlavor(flavor, billingMode, zones[0]));
  const commonIds = azResults.slice(1).map((rows, index) => new Set(rows.filter((flavor) => commercialFlavor(flavor, billingMode, zones[index + 1])).map((flavor) => flavor.id)));
  return first.filter((flavor) => commonIds.every((ids) => ids.has(flavor.id)))
    .map((flavor) => ({
      id: flavor.id,
      label: `${Number(flavor.vcpus)} 核 / ${Number(flavor.ram ?? flavor.memory) / 1024} GB · ${flavor.id.startsWith('x1.') ? 'Flexus X' : 'ECS'}`,
      vcpus: Number(flavor.vcpus), memoryGb: Number(flavor.ram ?? flavor.memory) / 1024
    }))
    .sort((a, b) => a.vcpus - b.vcpus || a.memoryGb - b.memoryGb || a.id.localeCompare(b.id));
}
