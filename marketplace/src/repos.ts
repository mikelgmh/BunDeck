/**
 * Reglas de repositorios git (reimplementadas, patrón de DashHub
 * `repositories/archive.ts` citado en el estudio): parseo de URL y URL de
 * archivo de un release, siempre fijado al SHA cuando existe.
 */
import type { RepoHost } from './repo';

export interface ParsedRepo {
  host: RepoHost;
  /** `owner/repo` en GitHub; ruta completa del proyecto en GitLab. */
  path: string;
  /** Último segmento (nombre del repo) para el archive de GitLab. */
  name: string;
  url: string;
}

export function parseRepoUrl(input: string): ParsedRepo | null {
  let url: URL;
  try { url = new URL(input.trim()); } catch { return null; }
  if (url.protocol !== 'https:') return null;
  const parts = url.pathname.replace(/\.git$/, '').split('/').filter(Boolean);
  if (url.hostname === 'github.com' && parts.length >= 2) {
    const path = parts.slice(0, 2).join('/');
    return { host: 'github', path, name: parts[1], url: `https://github.com/${path}` };
  }
  if (url.hostname === 'gitlab.com' && parts.length >= 2 && !parts.includes('-')) {
    const path = parts.join('/');
    return { host: 'gitlab', path, name: parts[parts.length - 1], url: `https://gitlab.com/${path}` };
  }
  return null;
}

const SHA_RE = /^[0-9a-f]{40,64}$/i;

/**
 * URL del ZIP de un release: del commit fijado si hay SHA (mover el tag no
 * cambia lo que se descarga), si no del tag.
 */
export function archiveUrl(repo: ParsedRepo, tag: string, sha?: string | null): string {
  const ref = sha && SHA_RE.test(sha) ? sha : null;
  if (repo.host === 'github') {
    return `https://codeload.github.com/${repo.path}/zip/${ref ?? `refs/tags/${encodeURIComponent(tag)}`}`;
  }
  const shown = ref ?? encodeURIComponent(tag);
  return `https://gitlab.com/${repo.path}/-/archive/${shown}/${repo.name}-${shown}.zip`;
}

/** URL raw de un fichero en un commit/tag (para leer manifest.json en sync). */
export function rawFileUrl(repo: ParsedRepo, ref: string, file: string): string {
  if (repo.host === 'github') {
    return `https://raw.githubusercontent.com/${repo.path}/${ref}/${file}`;
  }
  return `https://gitlab.com/${repo.path}/-/raw/${encodeURIComponent(ref)}/${file}`;
}
