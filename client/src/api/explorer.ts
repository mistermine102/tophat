// (Explorer) GET /api/explorer: what players played in a position (shared/explorer.ts). Prototype: the Nuxt dev
// server answers it from a sample (server/api/explorer.get.ts); a static build has no such route (404: no explorer).
import type { ExplorerBucket, ExplorerResult } from '@chess-coach/shared/explorer';
import { ApiError } from './types';

export async function fetchExplorer(fen: string, bucket: ExplorerBucket, base = '/api/explorer'): Promise<ExplorerResult> {
  const res = await fetch(`${base}?${new URLSearchParams({ fen, bucket: String(bucket) })}`);
  if (!res.ok) throw new ApiError(`explorer: HTTP ${res.status}`, res.status);
  return (await res.json()) as ExplorerResult;
}
