<script setup lang="ts">
// (Explorer) The players' line under "Moves here": whose games (a rating bucket, the reviewed player's own by default;
// picking another is remembered) and how many games reached the position.
import { EXPLORER_BUCKETS, explorerBucketLabel, type ExplorerBucket } from '@chess-coach/shared/explorer';
import { computed } from 'vue';
import { bucketForPlayer, formatGames } from '../lib/explorer';
import { useSession } from '../stores/session';

/** games: in the position (null while on its way). */
defineProps<{ games: number | null }>();
const session = useSession();
const own = computed(() => (session.state.game ? bucketForPlayer(session.state.game.headers, session.state.you) : null));

function onChange(e: Event) {
  const b = Number((e.target as HTMLSelectElement).value) as ExplorerBucket;
  session.setExplorerBucket(b === own.value ? null : b);
}
</script>

<template>
  <div class="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-neutral-500" data-testid="explorer-footer">
    <span>Players rated</span>
    <select class="bucket" :value="session.explorerBucketUsed.value" aria-label="Rating of the players" data-testid="explorer-bucket" @change="onChange">
      <option v-for="b in EXPLORER_BUCKETS" :key="b" :value="b">{{ explorerBucketLabel(b) }}{{ b === own ? ' (you)' : '' }}</option>
    </select>
    <span aria-hidden="true">·</span>
    <span v-if="games === null" class="th-skel inline-block h-2.5 w-14"></span>
    <span v-else-if="games" class="tabular-nums" data-testid="explorer-games">{{ formatGames(games) }}</span>
    <span v-else data-testid="explorer-games">no games here</span>
  </div>
</template>

<style scoped>
.bucket {
  border-radius: 5px;
  border: 1px solid color-mix(in srgb, var(--th-ink-soft) 40%, transparent);
  background: var(--th-paper);
  padding: 0 2px;
  color: var(--th-ink);
  font-size: 11px;
  font-weight: 600;
  line-height: 18px;
  cursor: pointer;
}
</style>
