// (Explorer) GET /api/explorer: what players played in a position (shared/explorer.ts). Answered by the explorer service
// (explorer/src/serve.ts) behind the site, and by the dev server's route (server/api/explorer.get.ts). A host without
// it answers 404, or (a single-page fallback) HTML: both count as "no explorer" (a 404 ApiError).
import type { ExplorerBucket, ExplorerResult } from '@chess-coach/shared/explorer';
import { ApiError } from './types';

export async function fetchExplorer(fen: string, bucket: ExplorerBucket, base = '/api/explorer'): Promise<ExplorerResult> {
  const res = await fetch(`${base}?${new URLSearchParams({ fen, bucket: String(bucket) })}`);
  if (!res.ok) throw new ApiError(`explorer: HTTP ${res.status}`, res.status);
  if (!res.headers.get('content-type')?.includes('json')) throw new ApiError('explorer: not a JSON answer (no explorer service)', 404);
  return (await res.json()) as ExplorerResult;
}
