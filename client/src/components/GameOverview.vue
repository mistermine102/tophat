<script setup lang="ts">
// Start position: the game (players, event, opening; `summary`: the accuracy summary at the top of the same card).
// Used by every layout; layout A and the phone layout pass `summary` (no separate Accuracy panel), `compact` goes on to
// the summary. (The mistakes are a tap away with "Next mistake"; the move list marks them too.)
import { computed } from 'vue';
import { ENDING_TEXT, gameEnding } from '../lib/ending';
import { useSession } from '../stores/session';
import SummaryCompact from './SummaryCompact.vue';

defineProps<{ summary?: boolean; compact?: boolean }>();
const session = useSession();
const game = computed(() => session.state.game);
const header = computed(() => {
  const g = game.value;
  if (!g) return null;
  const h = g.headers;
  return {
    white: h.White ?? 'White',
    black: h.Black ?? 'Black',
    result: h.Result ?? '*',
    ending: (() => {
      const e = gameEnding(g);
      return e ? ENDING_TEXT[e] : null;
    })(),
    date: h.Date?.replace(/\./g, '-') ?? '',
    event: [h.Event, h.TimeControl ? `${Math.round(Number(h.TimeControl) / 60) || h.TimeControl} min` : null].filter(Boolean).join(' · '),
  };
});
const opening = computed(() => {
  let name: string | null = null;
  for (let p = 1; p <= (game.value?.moves.length ?? 0); p++) {
    const b = session.state.analyses[p]?.labelReason.book;
    if (!b) break;
    name = `${b.name} (${b.eco})`;
  }
  return name;
});
</script>

<template>
  <div class="flex flex-col gap-3" data-testid="game-overview">
    <section class="th-panel p-4">
      <SummaryCompact v-if="summary" bare :compact="compact" class="mb-3 border-b border-white/10 pb-2.5" />
      <div class="th-display text-[15px] font-semibold italic text-neutral-400">Game</div>
      <div v-if="header" class="th-display mt-1 text-xl font-bold text-neutral-50">
        {{ header.white }} <span class="text-neutral-500">vs</span> {{ header.black }}
        <span class="ml-1 text-base font-medium text-neutral-400">{{ header.result }}<template v-if="header.ending"> · {{ header.ending }}</template></span>
      </div>
      <div v-if="header" class="mt-0.5 text-sm text-neutral-400">{{ [header.event, header.date].filter(Boolean).join(' · ') }}</div>
      <div v-if="opening" class="mt-2 text-sm text-neutral-300">Opening: {{ opening }}</div>
    </section>
  </div>
</template>
