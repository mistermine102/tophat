<script setup lang="ts">
// Compact game summary for the prototype layouts: per side accuracy and the error counts (?! ? ✕ ??) plus brilliant and great
// moves, one row per player (name + colour dot; the side at the bottom of the board first). `compact` (the phone layout):
// the name takes what is left of the row, the number and the counts tighter, so it fits a 320px screen. `bare`: no panel
// of its own (at the top of the game card / the verdict card). Both (the phone's cards): no header line either (no
// "Accuracy" title, label guide or "partial"), the rows smaller still, so the verdict below stays in view.
import type { Color, Label } from '@chess-coach/shared';
import { computed } from 'vue';
import { LABELS } from '../lib/labels';
import { uiMode } from '../lib/uiMode';
import { useSession } from '../stores/session';
import LabelGlyph from './LabelGlyph.vue';
import LabelLegend from './LabelLegend.vue';

const props = defineProps<{ compact?: boolean; bare?: boolean }>();
const tight = computed(() => props.compact && props.bare);
const session = useSession();
const summary = computed(() => session.summary.value);
const progress = computed(() => session.progress.value);
const you = computed<Color>(() => session.state.you);
const rows = computed(() => {
  const opp: Color = you.value === 'white' ? 'black' : 'white';
  return [
    { who: 'You', color: you.value },
    { who: 'Opp', color: opp },
  ].map((r) => {
    const s = r.color === 'white' ? summary.value?.white : summary.value?.black;
    return {
      ...r,
      name: session.state.game?.headers[r.color === 'white' ? 'White' : 'Black'] ?? (r.color === 'white' ? 'White' : 'Black'),
      acc: s?.accuracy === null || s?.accuracy === undefined ? '—' : s.accuracy.toFixed(1),
      counts: SHOWN.map((l) => ({ l, n: s?.counts[l] ?? 0 })),
    };
  });
});
const SHOWN: Label[] = ['brilliant', 'great', 'inaccuracy', 'mistake', 'miss', 'blunder'];
const complete = computed(() => progress.value.total > 0 && progress.value.done >= progress.value.total);
</script>

<template>
  <section :class="bare ? '' : 'th-panel px-3.5 py-2.5'" data-testid="summary">
    <div v-if="!tight" class="mb-1 flex items-center justify-between">
      <span class="flex items-center gap-2">
        <span class="th-display text-[15px] font-semibold italic text-neutral-400">Accuracy</span>
        <!-- layout A draws the move's consequences on the board: the guide explains their colours too -->
        <LabelLegend :board="uiMode === 'a'" />
      </span>
      <span v-if="!complete && progress.total" class="text-[11px] text-neutral-500" data-testid="summary-progress">partial · {{ progress.done }}/{{ progress.total }}</span>
    </div>
    <div v-for="r in rows" :key="r.who" class="flex items-center gap-2" :class="tight ? 'leading-tight' : 'py-0.5'">
      <span class="flex min-w-0 items-center gap-1.5 font-semibold text-neutral-300" :class="[compact ? 'flex-1' : 'w-[7.5rem]', tight ? 'text-[12px]' : 'text-[13px]']" :title="r.name">
        <span class="h-2.5 w-2.5 shrink-0 rounded-full" :class="r.color === 'white' ? 'th-side-white' : 'th-side-black'"></span>
        <span class="truncate">{{ r.name }}</span>
      </span>
      <span class="th-display text-right font-bold leading-tight tabular-nums text-neutral-50" :class="tight ? 'w-9 text-[15px]' : compact ? 'w-11 text-[19px]' : 'w-14 text-[22px]'" title="Accuracy" :data-testid="r.who === 'You' ? 'acc-you' : 'acc-opp'">{{ r.acc }}</span>
      <span class="ml-auto flex shrink-0 items-center" :class="compact ? 'gap-1' : 'gap-1.5'">
        <span
          v-for="c in r.counts"
          :key="c.l"
          class="inline-flex items-center gap-0.5 tabular-nums"
          :class="[c.n ? 'text-neutral-100' : 'text-neutral-600 opacity-50', tight ? 'text-[11px]' : 'text-[12px]']"
          :title="`${LABELS[c.l].name}: ${c.n}`"
          :data-count="`${r.who === 'You' ? 'you' : 'opp'}-${c.l}`"
        >
          <LabelGlyph :label="c.l" size="xs" />{{ c.n }}
        </span>
      </span>
    </div>
    <div v-if="!complete && progress.total" class="mt-1 h-1 overflow-hidden rounded bg-neutral-700">
      <div class="h-full bg-amber-500 transition-[width] duration-200" :style="{ width: `${(progress.done / progress.total) * 100}%` }"></div>
    </div>
  </section>
</template>
