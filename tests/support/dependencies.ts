import type { Dependency, Evidence } from '@eventschema/core';

/** Builds a dependency record with sensible defaults for tests. */
export function dependency(
  service: string,
  role: Dependency['role'],
  event: string,
  versions: number[],
  extra: Partial<Dependency> & { evidence?: Evidence } = {},
): Dependency {
  const evidence = extra.evidence ?? 'both';
  const seen = '2026-01-01T00:00:00.000Z';
  return {
    service: { id: `svc_${service}`, name: service, application: null, owner: null },
    namespace: 'default',
    event,
    role,
    environment: 'production',
    environmentKind: 'production',
    evidence,
    declared:
      evidence === 'observed' ? null : { version: versions[0] ?? null, declaredBy: 'test', declaredAt: seen },
    observed:
      evidence === 'declared'
        ? []
        : versions.map((version) => ({
            version,
            messageCount: 10,
            errorCount: 0,
            firstSeenAt: seen,
            lastSeenAt: seen,
          })),
    activeVersions: versions,
    health: { status: evidence === 'declared' ? 'unknown' : 'healthy', reason: '' },
    ...extra,
  };
}
