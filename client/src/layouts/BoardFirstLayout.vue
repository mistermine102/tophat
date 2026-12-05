<script setup lang="ts">
// Prototype A "Board-first" (`?ui=a`): a big board with the label badge on the moved piece and the move's consequences
// drawn on it (tinted, tagged squares + thin arrows, lib/consequences.ts), the players above / below it (PlayerBar:
// taken pieces and +N material). Next to it: the summary, the verdict card (one sentence, round 10; the better move is
// the arrow on the board), "Moves here" while "Show best move" is on (what the arrows' moves do, TopIdeas), the
// main-line move list, the move controls and the eval graph.
//
// Sizing and arrangement come from the space <main> has (lib/fitLayoutA.ts):
// - 'stack' (narrow screens): the controls and the graph under the board, one side column.
// - 'wide' (e.g. a laptop's short, wide screen): the board takes the full height, two side columns — this move
//   (summary, verdict, "Moves here"; the controls and the graph at its bottom, next to the board) and the game
//   (the move list, full height).
// The side columns are zoomed as a whole (text, glyphs, buttons) in proportion to the height, so the panels grow with
// the board instead of staying small next to a sea of empty background.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import BoardView from '../components/BoardView.vue';
import EvalBar from '../components/EvalBar.vue';
import EvalGraph from '../components/EvalGraph.vue';
import GameOverview from '../components/GameOverview.vue';
import MoveList from '../components/MoveList.vue';
import NavControls from '../components/NavControls.vue';
import PlayerBar from '../components/PlayerBar.vue';
import TopIdeas from '../components/TopIdeas.vue';
import VerdictCard from '../components/VerdictCard.vue';

import { isCheckmate, sideToMove } from '../lib/chess';
import { COL_A, COL_B, fitLayoutA } from '../lib/fitLayoutA';
import { useMove } from '../lib/useMove';
import { gameEnding } from '../lib/ending';

import { useSession } from '../stores/session';

const session = useSession();
const m = useMove(session);
const node = m.node;
const tree = computed(() => session.state.tree);
const game = computed(() => session.state.game);
// players around the board, as on chess.com: the side at the bottom ("You") below, the other one above
const bottomColor = computed(() => session.state.orientation);
const ending = computed(() => (game.value ? gameEnding(game.value) : null));
const topColor = computed(() => (session.state.orientation === 'white' ? 'black' : 'white'));

// --- eval bar / graph (as in the classic board column) ---
const evalScore = computed(() => {
  const n = node.value;
  if (!n) return null;
  if (n.ply === 0) return session.state.analyses[1]?.evalBefore ?? null;
  if (m.a.value) return m.a.value.evalAfter;
  return n.mainPly !== null ? (session.state.analyses[n.mainPly + 1]?.evalBefore ?? null) : null;
});
const mated = computed(() => (node.value && isCheckmate(node.value.fen) ? sideToMove(node.value.fen) : null));
const graphPly = computed(() => (node.value && tree.value ? (tree.value.branchPoint(node.value).mainPly ?? 0) : 0));

// "Moves here" is showing: the verdict / game card gives it room
const ideasOn = computed(() => session.ideasHere.value !== null);

// --- sizes from <main>'s content box (the header above it has a fixed height: no feedback loop) ---
const root = ref<HTMLElement>();
const box = ref<{ w: number; h: number } | null>(null);
let ro: ResizeObserver | null = null;
onMounted(() => {
  ro = new ResizeObserver(([e]) => {
    if (e) box.value = { w: e.contentRect.width, h: e.contentRect.height };
  });
  ro.observe(root.value!);
});
onBeforeUnmount(() => ro?.disconnect());
const fit = computed(() => (box.value ? fitLayoutA(box.value.w, box.value.h) : null));
const mode = computed(() => fit.value?.mode ?? 'stack');
// until measured: the CSS fallbacks below (the old fixed sizes)
const vars = computed(() => {
  const f = fit.value;
  if (!f) return undefined;
  return {
    '--pa-board': `${f.board}px`,
    '--pa-z': String(f.z),
    '--pa-zp': String(f.zp),
    '--pa-side': `${f.mode === 'wide' ? COL_A + 20 + COL_B : COL_A}px`,
    '--pa-col': `${f.col}px`,
  };
});
</script>

<template>
  <main ref="root" class="pa flex min-h-0 flex-1 items-center justify-center gap-5 p-4" :class="`pa-${mode}`" :style="vars" data-layout="a" :data-fit="mode">
    <!-- board column (stack: with the controls and the graph under the board) -->
    <div class="pa-boardcol flex shrink-0 flex-col gap-2">
      <PlayerBar v-if="game" class="pa-player" :color="topColor" :headers="game.headers" :fen="node?.fen ?? null" :ending="ending" />
      <div class="-mt-1 flex gap-2">
        <div class="pa-board-h">
          <EvalBar :score="evalScore" :mated="mated" :orientation="session.state.orientation" :pending="session.isPending(node)" />
        </div>
        <div class="pa-board th-board-frame">
          <BoardView consequences />
        </div>
      </div>
      <PlayerBar v-if="game" class="pa-player -mt-1" :color="bottomColor" :headers="game.headers" :fen="node?.fen ?? null" :ending="ending" />
      <template v-if="mode === 'stack'">
        <NavControls
          class="pa-row"
          :can-prev="!!node?.parent"
          :can-next="!!node?.children.length"
          :in-side-line="!!tree?.inSideLine"
          :can-mistake="session.nextMistakePly.value !== null"
          @first="session.first()"
          @prev="session.prev()"
          @next="session.next()"
          @last="session.last()"
          @flip="session.flip()"
          @back="session.backToGame()"
          @mistake="session.nextMistake()"
        />
        <div class="pa-row h-[52px]">
          <EvalGraph v-if="game" :moves="game.moves" :analyses="session.state.analyses" :current-ply="graphPly" @select="(p) => session.goToMainPly(p)" />
        </div>
      </template>
    </div>

    <!-- the side columns, zoomed together. stack: one column (the two below run into one); wide: side by side -->
    <div class="pa-side flex min-h-0 shrink-0">
      <!-- this move: summary, the verdict card, "Moves here" (wide: the controls and the graph below) -->
      <div class="pa-col-a flex min-h-0 flex-col gap-3">
        <!-- the accuracy summary is at the top of the game card / the verdict card, not a panel of its own -->
        <div class="pa-explain shrink-0 overflow-y-auto" :class="{ 'pa-explain-short': ideasOn && node && node.ply !== 0 }" data-testid="explanation">
          <GameOverview v-if="!node || node.ply === 0" summary />
          <VerdictCard v-else summary />
        </div>
        <TopIdeas class="pa-ideas min-h-0 overflow-y-auto" />
        <!-- wide: the controls and the graph at the bottom, right next to the board -->
        <template v-if="mode === 'wide'">
          <NavControls
            class="mt-auto"
            two-rows
            :can-prev="!!node?.parent"
            :can-next="!!node?.children.length"
            :in-side-line="!!tree?.inSideLine"
            :can-mistake="session.nextMistakePly.value !== null"
            @first="session.first()"
            @prev="session.prev()"
            @next="session.next()"
            @last="session.last()"
            @flip="session.flip()"
            @back="session.backToGame()"
            @mistake="session.nextMistake()"
          />
          <div class="h-[52px] shrink-0">
            <EvalGraph v-if="game" :moves="game.moves" :analyses="session.state.analyses" :current-ply="graphPly" @select="(p) => session.goToMainPly(p)" />
          </div>
        </template>
      </div>
      <!-- the game: the move list (wide: a column of its own, the full height) -->
      <div class="pa-col-b flex min-h-0 flex-col gap-3">
        <MoveList class="min-h-[150px]" :side-lines="false" />
      </div>
    </div>
  </main>
</template>

<style scoped>
/* Fallbacks until <main> is measured (and without ResizeObserver): the old fixed sizes. fitLayoutA sets these. */
.pa {
  --pa-board: clamp(300px, min(100vh - 272px, 100vw - 480px), 720px);
  --pa-z: 1;
  --pa-zp: 1;
  --pa-side: 380px;
}
/* zoomed a little less than the side columns; width / margin divided back so they still line up with the board */
.pa-player {
  zoom: var(--pa-zp);
  width: calc(var(--pa-board) / var(--pa-zp));
  margin-left: calc(2.25rem / var(--pa-zp)); /* lined up with the board, past the eval bar */
}
.pa-board {
  width: var(--pa-board);
  height: var(--pa-board);
}
.pa-board-h {
  height: var(--pa-board);
}
.pa-row {
  width: calc(var(--pa-board) + 2.25rem);
}
.pa-side {
  zoom: var(--pa-z);
  width: var(--pa-side);
}
/* Measured: the side columns are as tall as the board column (zoom scales lengths, so divided back), and the whole
   block sits centred in <main>. On a tall screen the board stops at its max size; without this the columns ran on to
   the bottom of the screen, the controls and graph far below the board. Fallback (unmeasured): the full height. */
.pa-boardcol,
.pa-side {
  max-height: 100%;
}
.pa[style*='--pa-col'] .pa-side {
  height: calc(var(--pa-col) / var(--pa-z));
}
.pa:not([style*='--pa-col']) {
  align-items: stretch;
}
/* stack: the two columns run into one */
.pa-stack .pa-side {
  flex-direction: column;
  gap: 0.75rem;
}
.pa-stack .pa-col-a,
.pa-stack .pa-col-b {
  display: contents;
}
/* wide: side by side */
.pa-wide .pa-side {
  gap: 20px;
}
.pa-wide .pa-col-a {
  width: 380px;
}
.pa-wide .pa-col-b {
  flex: 1;
  min-width: 0;
}
.pa-explain {
  max-height: 62%;
}
.pa-explain-short {
  max-height: 48%; /* the accuracy summary is in this card too */
}
/* wide: the controls take room at the bottom of this column, so the verdict / game card (it scrolls) gives way too
   rather than push them off the screen */
.pa-wide .pa-explain {
  flex-shrink: 1;
  min-height: 6rem;
}
/* the "Moves here" list shrinks before the move list does, but never below a few rows */
.pa-ideas {
  flex: 0 1 auto;
  min-height: 132px;
}
</style>
