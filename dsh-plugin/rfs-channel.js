/**
 * Controlled RFS execution boundary.
 *
 * V1.2 architecture requires RFS as the only real delivery engine.  The
 * business plugin must not fall back to local Terraform CLI or generic
 * OpenAPI writes.  A platform bridge supplies the concrete RFS calls; until
 * one is configured every write operation fails closed.
 */
export function createRfsDeploymentChannel(bridge = null) {
  const available = !!bridge && typeof bridge.prepare === 'function' && typeof bridge.apply === 'function' && typeof bridge.destroy === 'function';

  const unavailable = (operation) => ({
    ok: false,
    error: {
      code: 'RFS_CHANNEL_UNCONFIGURED',
      message: `RFS ${operation} 通道尚未接入平台桥，真实资源操作已阻断。`
    }
  });

  return {
    available,

    async prepare(intent) {
      if (!available) return unavailable('prepare');
      return bridge.prepare(intent);
    },

    async apply(approval) {
      if (!available) return unavailable('apply');
      return bridge.apply(approval);
    },

    async destroy(request) {
      if (!available) return unavailable('destroy');
      return bridge.destroy(request);
    }
  };
}
