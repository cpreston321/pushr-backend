import type { Adapter } from './types';

/**
 * Vercel webhook adapter.
 *
 * Events are `{ id, type, createdAt, payload }`; deployment events carry
 * `payload.deployment` (name, url, Git metadata), `payload.target`
 * ("production" or null for previews) and `payload.links.deployment`.
 * Failures page; a started deployment arrives quietly; other event types
 * arrive titled after their type.
 */
export const vercelAdapter: Adapter = (payload) => {
  if (!isObject(payload) || typeof payload.type !== 'string') return null;
  const type = payload.type;
  const p: Record<string, any> = isObject(payload.payload) ? payload.payload : {};
  const deployment: Record<string, any> = isObject(p.deployment) ? p.deployment : {};
  const meta: Record<string, any> = isObject(deployment.meta) ? deployment.meta : {};
  const project = firstString(deployment.name, p.name, p.project?.name) ?? 'Vercel';
  const where = p.target === 'production' ? 'production' : 'preview';
  const commit = firstString(meta.githubCommitMessage, meta.gitlabCommitMessage, meta.bitbucketCommitMessage)?.split('\n')[0];
  const branch = firstString(meta.githubCommitRef, meta.gitlabCommitRef, meta.bitbucketCommitRef);
  const host = firstString(deployment.url, p.url);
  const url = firstString(p.links?.deployment) ?? (host ? `https://${host}` : undefined);
  const base = { eventType: type, url, data: { provider: 'vercel', type, project, target: where } };
  const body = [commit, branch].filter(Boolean).join(' · ') || host || '';

  switch (type) {
    case 'deployment.created':
      return { ...base, title: `${project}: deploying to ${where}`, body, priority: 4 };
    case 'deployment.succeeded':
    case 'deployment.ready':
      return { ...base, title: `${project} is live on ${where}`, body };
    case 'deployment.promoted':
      return { ...base, title: `${project} promoted to production`, body };
    case 'deployment.error':
      return { ...base, title: `${project}: ${where} deployment failed`, body, priority: where === 'production' ? 8 : 6 };
    case 'deployment.canceled':
      return { ...base, title: `${project}: ${where} deployment canceled`, body, priority: 4 };
    default: {
      const words = type.replace(/[._-]/g, ' ');
      return { ...base, title: `${project}: ${words}`, body, priority: 4 };
    }
  }
};

function firstString(...values: unknown[]): string | undefined {
  return values.find((v): v is string => typeof v === 'string' && v.length > 0);
}

function isObject(v: unknown): v is Record<string, any> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
