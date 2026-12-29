/**
 * Interfaz de repositorio del marketplace. Los handlers y el sync dependen
 * SOLO de esta interfaz; la única implementación que habla con Postgres es
 * `repo-pg.ts` (Bun.SQL), y los tests usan `repo-fake.ts` en memoria.
 */

import type { PreviewData } from './preview';

export type { PreviewData };

export type ExtensionStatus = 'pending' | 'published' | 'hidden' | 'rejected' | 'blocked';
export type RepoHost = 'github' | 'gitlab';
export type ReleaseSourceType = 'git' | 'zip';

export interface ExtensionRow {
  id: string;
  slug: string;
  title: string;
  summary: string;
  description: string;
  category: string;
  tags: string[];
  images: string[];
  logo: string | null;
  youtubeId: string | null;
  homepage: string | null;
  license: string | null;
  engine: string | null;
  os: string[];
  permissions: string[];
  dependencies: Array<{ slug: string }>;
  repoUrl: string;
  repoHost: RepoHost | null;
  repoId: string | null;
  builtin: boolean;
  authorId: string | null;
  authorName: string | null;
  /** Username de `users` si el autor es una cuenta (null en builtins sembrados). */
  authorUsername?: string | null;
  status: ExtensionStatus;
  blockedReason: string | null;
  notice: string | null;
  noticeLevel: string;
  downloads: number;
  likes: number;
  /** Preview de ficha (T3, aditivo): acción/widget principal o null. */
  previewData?: PreviewData | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface ReleaseRow {
  id: string;
  extensionId: string;
  tag: string;
  version: string;
  sha: string | null;
  notes: string;
  sourceType: ReleaseSourceType;
  sourceUrl: string | null;
  sha256: string | null;
  publishedAt: Date | string;
  firstSeenAt: Date | string;
}

export interface ListExtensionsOpts {
  q?: string;
  category?: string;
  source?: 'all' | 'builtin' | 'community';
  author?: string;
  sort?: 'downloads' | 'likes' | 'updated' | 'new';
  page: number;
  perPage: number;
}

export interface InsertReleaseInput {
  extensionId: string;
  tag: string;
  version: string;
  sha: string | null;
  notes: string;
  sourceType: ReleaseSourceType;
  sourceUrl: string | null;
  sha256: string | null;
  publishedAt: Date | string;
}

/** Fila de seed para builtins (mapeo catálogo daemon → extensions). */
export interface SeedExtensionRow {
  slug: string;
  title: string;
  summary: string;
  description: string;
  category: string;
  tags: string[];
  authorName: string | null;
  homepage: string | null;
  license: string | null;
  engine: string | null;
  os: string[];
  permissions: string[];
  repoUrl: string;
  repoHost: RepoHost | null;
  /** Preview derivada de la entrada del catálogo (T3, aditivo). */
  previewData?: PreviewData | null;
}

export interface MarketplaceRepo {
  health(): Promise<boolean>;
  applyMigrations(): Promise<string[]>;
  listExtensions(opts: ListExtensionsOpts): Promise<{ items: ExtensionRow[]; total: number }>;
  /** Última release por extensión (para las cards sin N+1). */
  latestReleasesByExtension(extensionIds: string[]): Promise<Map<string, ReleaseRow>>;
  getBySlug(slug: string): Promise<{ ext: ExtensionRow; releases: ReleaseRow[] } | null>;
  getRelease(slug: string, tag: string): Promise<{ ext: ExtensionRow; release: ReleaseRow } | null>;
  recordDownload(extensionId: string, ipHash: string, day: string): Promise<void>;
  getSetting(key: string): Promise<unknown | null>;
  listSyncTargets(): Promise<ExtensionRow[]>;
  setRepoId(extensionId: string, repoId: string): Promise<void>;
  setBlockedReason(extensionId: string, reason: string | null): Promise<void>;
  insertRelease(input: InsertReleaseInput): Promise<'inserted' | 'exists'>;
  deleteReleasesNotIn(extensionId: string, tags: string[]): Promise<number>;
  setPreviewData(extensionId: string, data: PreviewData | null): Promise<void>;
  /** Conteos de publicadas por categoría (chips del catálogo web T3). */
  categoryCounts(): Promise<Map<string, number>>;
  upsertBuiltin(row: SeedExtensionRow): Promise<void>;
  close?(): Promise<void>;
}

export function isBlocked(ext: ExtensionRow): boolean {
  return ext.status === 'blocked' || !!ext.blockedReason;
}

export function blockedReasonOf(ext: ExtensionRow): string | null {
  if (!isBlocked(ext)) return null;
  return ext.blockedReason ?? 'blocked';
}
