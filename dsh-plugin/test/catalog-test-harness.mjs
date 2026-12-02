import { createCatalog as createProductionCatalog } from '../catalog.js';

const fixtureMarker = 'unit-test-only-isolated-run';

export function testAttestation(revision, checksum, result = 'pass') {
  return { fixtureMarker, revision, checksum, result, runId: `test-run-${revision}`, evidenceChecksum: 'a'.repeat(64), environment: 'isolated-unit-test' };
}

export function createCatalog(options) {
  return createProductionCatalog({
    ...options,
    verifyTestAttestation: async ({ revision, checksum, attestation }) => {
      if (attestation?.fixtureMarker !== fixtureMarker || attestation.revision !== revision || attestation.checksum !== checksum) return null;
      return attestation;
    }
  });
}

export { createProductionCatalog };
export { readVerifiedTemplateFiles } from '../catalog.js';
