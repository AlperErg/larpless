/**
 * Summary timeline runs: consecutive checks that read the same (label, activity, app) collapse into one row.
 * An hour of 10 s checks is 360 chunks; mounting a pressable row per chunk made scrolling lag on macOS, where
 * every Pressable re-checks the mouse on each scroll frame and every Text redraws as it scrolls into view.
 */
import type { Chunk, StudyModule } from '../../contracts/domain';
import { lookChunk } from './derive';

export interface ChunkRun {
  /** The first chunk's id: stable while later chunks join the run. */
  id: string;
  chunks: Chunk[];
  startedAt: number;
  totalS: number;
}

/** What the timeline row shows for a chunk's activity. */
export function chunkActivity(c: Pick<Chunk, 'kind' | 'reason' | 'activity'>): string {
  return c.kind === 'distracted' && c.reason === 'phone' ? 'Phone' : c.activity;
}

function runKey(c: Chunk, modules: StudyModule[]): string {
  return JSON.stringify([lookChunk(c, modules).label, c.kind, chunkActivity(c), c.appName ?? '']);
}

/** Group consecutive chunks that look the same in the timeline. Keeps chunk order. */
export function groupChunkRuns(chunks: Chunk[], modules: StudyModule[]): ChunkRun[] {
  const runs: ChunkRun[] = [];
  let prevKey: string | null = null;
  for (const c of chunks) {
    const key = runKey(c, modules);
    const last = runs[runs.length - 1];
    if (last && key === prevKey) {
      last.chunks.push(c);
      last.totalS += c.durationS;
    } else {
      runs.push({ id: c.id, chunks: [c], startedAt: c.startedAt, totalS: c.durationS });
    }
    prevKey = key;
  }
  return runs;
}

/** Runs shown before "Show more", and how many each press adds. */
export const TIMELINE_PAGE = 50;
