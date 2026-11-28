<script setup lang="ts">
// "Moves here": the engine's top moves in the position on the board, next to the "Show best move" arrows (same
// numbers, same colours), with their scores. No sentences. Hovering a move highlights its squares.
// (Brilliant lines) A sound sacrifice gets the Brilliant colour and "!!"; one from outside the engine's list comes
// after it, below a thin rule.
// (Explorer) What players at a rating played here (lib/explorer.ts): a "% played" bar on each engine move, and the
// popular moves outside the engine's list below a rule. The rating picker and game count go at the bottom.
import { computed } from 'vue';
import { sideToMove } from '../lib/chess';
import { engineWithShares, formatShare, humanRows } from '../lib/explorer';
import { formatScore } from '../lib/format';
import { LABELS } from '../lib/labels';
import { topLabelFill } from '../lib/topArrows';
import { useSession } from '../stores/session';
import ExplorerFooter from './ExplorerFooter.vue';

const session = useSession();
const ideas = computed(() => session.ideasHere.value);
const toMove = computed(() => {
  const fen = session.state.tree?.current.fen;
  return fen ? (sideToMove(fen) === 'white' ? 'White' : 'Black') : null;
});

interface Row {
  n: number;
  uci: string;
  san: string;
  score: string | null;
  fill: string;
  brilliant: boolean;
  extra: boolean;
  title?: string;
}

const BRILLIANT = LABELS.brilliant;

const rows = computed<Row[]>(() =>
  session.topHere.value.map((m, i) => ({
    n: i + 1,
    uci: m.uci,
    san: m.san,
    score: 'score' in m && m.score ? formatScore(m.score) : null,
    fill: topLabelFill(m, i),
    brilliant: 'brilliant' in m && !!m.brilliant,
    extra: 'extra' in m && !!m.extra,
    ...('brilliant' in m && m.brilliant ? { title: `Brilliant: a sound sacrifice of the ${m.brilliant.piece.role}` } : {}),
  })),
);

function highlight(uci: string | null) {
  session.setHighlight(uci ? [uci.slice(0, 2), uci.slice(2, 4)] : []);
}

// (Explorer)
const explorer = computed(() => session.explorerHere.value);
const result = computed(() => (explorer.value && explorer.value !== 'pending' ? explorer.value : null));
const fen = computed(() => session.state.tree?.current.fen ?? '');
/** The engine's moves' shares (same order as `rows`), null until the players' moves are in. */
const shares = computed(() => (result.value ? engineWithShares(fen.value, session.topHere.value, result.value) : null));
const human = computed(() => (result.value ? humanRows(fen.value, session.topHere.value, result.value) : []));
/** Moves players often choose that aren't among the engine's: 5% or more, up to 3. */
const alsoPlayed = computed(() => human.value.filter((r) => r.rank === null && r.share >= 0.05).slice(0, 3));
const footerGames = computed(() => (explorer.value === 'pending' ? null : (result.value?.games ?? 0)));
</script>

<template>
  <!-- on while "Show best move" is: the moves still on their way show as placeholder rows, and the list is always at
       least three rows high, so the panel neither disappears nor jumps while a position is evaluated -->
  <section v-if="ideas !== null" class="th-panel p-4" data-testid="top-ideas">
    <div class="mb-2.5 flex items-center gap-2">
      <h3 class="text-xs font-semibold uppercase tracking-wide text-neutral-400">Moves here</h3>
      <span v-if="toMove" class="text-[12px] text-neutral-500">{{ toMove }} to move</span>
    </div>
    <ol v-if="!rows.length" class="ideas-list space-y-1.5" aria-busy="true" aria-label="Finding the best moves" data-testid="top-ideas-skeleton">
      <li v-for="i in 3" :key="i" class="flex h-5 items-center gap-2">
        <span class="th-skel h-[18px] w-[18px] shrink-0 rounded-full!"></span>
        <span class="th-skel h-3.5" :class="i === 1 ? 'w-10' : 'w-8'"></span>
        <span class="th-skel h-3 w-7"></span>
      </li>
    </ol>
    <ol v-else class="ideas-list space-y-1.5">
      <li
        v-for="(r, i) in rows"
        :key="r.uci"
        class="rounded-md"
        :class="{ 'extra-row': r.extra && (i === 0 || !rows[i - 1]!.extra) }"
        data-testid="top-idea"
        :data-uci="r.uci"
        :data-brilliant="r.brilliant || undefined"
        :title="r.title"
        @mouseenter="highlight(r.uci)"
        @mouseleave="highlight(null)"
      >
        <div class="flex h-5 items-center gap-2">
          <span class="rank" :style="{ background: r.fill }" aria-hidden="true">{{ r.n }}</span>
          <b class="text-[14px]" :class="r.brilliant ? '' : 'text-neutral-100'" :style="r.brilliant ? { color: BRILLIANT.color } : undefined">{{ r.san }}<span v-if="r.brilliant" class="ml-0.5">{{ BRILLIANT.glyph }}</span></b>
          <span v-if="r.score" class="text-[12px] tabular-nums text-neutral-500">{{ r.score }}</span>
          <!-- (Explorer) how often players chose it -->
          <span v-if="explorer && footerGames !== 0" class="share ml-auto" data-testid="explorer-share">
            <template v-if="shares">
              <span class="share-bar"><i :style="{ width: `${Math.round((shares[i]?.share ?? 0) * 100)}%` }"></i></span>
              <span class="share-pct">{{ formatShare(shares[i]?.share ?? 0) }}</span>
            </template>
            <span v-else class="th-skel h-2.5 w-14"></span>
          </span>
        </div>
      </li>
      <!-- (Explorer) popular, but not one of the engine's moves -->
      <template v-if="explorer">
        <li
          v-for="(r, k) in alsoPlayed"
          :key="r.uci"
          :class="{ 'extra-row': k === 0 }"
          data-testid="explorer-also"
          :data-uci="r.uci"
          @mouseenter="highlight(r.uci)"
          @mouseleave="highlight(null)"
        >
          <div class="flex h-5 items-center gap-2">
            <span class="rank rank-none" aria-hidden="true"></span>
            <b class="text-[14px] text-neutral-300">{{ r.san }}</b>
            <span class="text-[11px] text-neutral-500">not in the engine's top</span>
            <span class="share ml-auto">
              <span class="share-bar"><i :style="{ width: `${Math.round(r.share * 100)}%` }"></i></span>
              <span class="share-pct">{{ formatShare(r.share) }}</span>
            </span>
          </div>
        </li>
      </template>
    </ol>
    <ExplorerFooter v-if="explorer" class="mt-2" :games="footerGames" />
  </section>
</template>

<style scoped>
/* three rows (20px, 6px apart): the usual list, so its height doesn't change when the moves arrive */
.ideas-list {
  min-height: 72px;
}
.extra-row {
  margin-top: 0.5rem;
  padding-top: 0.5rem;
  border-top: 1px solid rgb(255 255 255 / 0.08);
}
.rank {
  display: inline-flex;
  height: 18px;
  width: 18px;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  border-radius: 9999px;
  font-size: 11px;
  font-weight: 700;
  color: #fff;
}
/* (Explorer) a players' move outside the engine's list: an empty, dashed dot */
.rank-none {
  border: 1.5px dashed color-mix(in srgb, var(--th-ink-soft) 45%, transparent);
}
/* how often players chose a move: a bar (--th-explorer) and its % */
.share {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.share-bar {
  display: block;
  height: 6px;
  width: 44px;
  overflow: hidden;
  border-radius: 3px;
  background: var(--th-paper-2);
}
.share-bar i {
  display: block;
  height: 100%;
  background: var(--th-explorer);
}
.share-pct {
  width: 30px;
  text-align: right;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--th-ink);
}
</style>
