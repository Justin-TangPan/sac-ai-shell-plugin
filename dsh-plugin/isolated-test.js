import { createHash, randomUUID } from 'node:crypto';

const ENVIRONMENT = 'isolated-server-template-test';

const canonical = (value) => JSON.stringify(value, Object.keys(value).sort());

export async function runIsolatedDraftTest({ preview, validate }) {
  const findings = [];
  let checked = null;
  try {
    checked = await validate(preview.draft);
  } catch (error) {
    findings.push(`template-validation: ${String(error?.message || error)}`);
  }

  if (checked?.asset?.checksum !== preview.checksum) findings.push('template checksum mismatch');
  if (!checked?.templateFileDigests || !Object.keys(checked.templateFileDigests).length) {
    findings.push('template file digest missing');
  }

  if (preview.draft?.id === 'hermes-agent') {
    const schema = checked?.schema || {};
    const password = schema.admin_password;
    if (!password || password.type !== 'secret' || password.required !== true) {
      findings.push('hermes-agent must require the sensitive admin_password field');
    }
    if (Object.hasOwn(schema, 'keypair_name')) findings.push('hermes-agent schema still exposes keypair_name');
    if (!checked?.plan?.outputs?.includes('access_instructions')) {
      findings.push('hermes-agent must expose access_instructions output');
    }
  }

  const result = findings.length ? 'fail' : 'pass';
  const evidence = {
    revision: preview.revision,
    checksum: preview.checksum,
    result,
    findings,
    schemaFields: Object.keys(checked?.asset?.schema || {}).sort(),
    outputs: checked?.asset?.plan?.outputs || []
  };
  return {
    result,
    revision: preview.revision,
    checksum: preview.checksum,
    runId: randomUUID(),
    evidenceChecksum: createHash('sha256').update(canonical(evidence)).digest('hex'),
    environment: ENVIRONMENT,
    findings
  };
}

export function verifyIsolatedTestAttestation(validate) {
  return async ({ revision, checksum, draft, attestation }) => {
    if (!attestation || attestation.environment !== ENVIRONMENT || attestation.revision !== revision || attestation.checksum !== checksum) return null;
    const expected = await runIsolatedDraftTest({ preview: { revision, checksum, draft }, validate });
    if (expected.result !== attestation.result || expected.evidenceChecksum !== attestation.evidenceChecksum) return null;
    return expected;
  };
}
