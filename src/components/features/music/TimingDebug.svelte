<script lang="ts">
import { onDestroy, onMount } from "svelte";
import { beatState, beatTriggerTime, inEffectWindow } from "@/utils/beat-utils";
import { contextLatency } from "./audio-context";
import { player } from "./player.svelte";

/**
 * timing 校准面板：仅当 URL 带 `?debug=1` 时渲染
 *
 * 只调整 offset（BPM 已在 frontmatter 中测定）：开启节拍器后试听并微调 offset，
 * 直到 click 与鼓点重合。歌词与光晕读取同一个 offset，会同步变化。
 *
 * 输出延迟也由节拍器一并测量：它决定 `player.time` 的补偿量，并与 click 的排程共用
 * 同一条时间轴，因此两者始终一致。
 *
 * 面板另有一行「特效区间」：与节拍环、光晕使用同一判定，调整 effects 时间戳时
 * 可直接看出当前这一拍是否应当闪烁。
 */

let { effects = [] }: { effects?: number[][] } = $props();

let visible = $state(false);
let offsetMs = $state(0);
let metronome = $state(false);
let copied = $state(false);
/** 节拍器 click 实际用的提前量（毫秒），只用于面板对照 */
let clickLeadMs = $state(0);

/** 每小节的拍数：节拍器重音与格子数量都依据它计算 */
const BEATS_PER_BAR = 4;
/** 采样间隔（以 tick 计）：节拍器按固定周期回调，该值使延迟采样按秒级间隔进行 */
const SAMPLE_EVERY = 25;
/** 预热采样次数：新建的 context 刚恢复时，读到的输出延迟尚未稳定 */
const WARMUP_SAMPLES = 8;

let ctx: AudioContext | null = null;
let timer: ReturnType<typeof setInterval> | undefined;
let copiedTimer: ReturnType<typeof setTimeout> | undefined;
/** 上一次排出去的 click 对应的音频时间，用于同一拍去重 */
let lastClickAt = Number.NaN;
/** 上一次排程时的时间轴位置，用于识别拖动/暂停造成的跳变 */
let lastNow = Number.NaN;
let tickCount = 0;
let latencySamples = 0;

const track = $derived(player.stageTrack);
const beat = $derived(
	track ? beatState(player.stageTime, track.bpm, player.stageOffset) : null,
);

/** 当前是小节里的第几格（由零起算） */
const cellIndex = $derived(
	beat ? ((beat.beat % BEATS_PER_BAR) + BEATS_PER_BAR) % BEATS_PER_BAR : -1,
);
/** 踩到拍时为满值，随后快速衰减——格子与光晕共用同一形状 */
const flash = $derived(beat && player.stagePlaying ? (1 - beat.phase) ** 3 : 0);
const cells = Array.from({ length: BEATS_PER_BAR }, (_, index) => index);

/** 当前这一拍的触发时刻是否在特效区间内（与节拍环、光晕同一判定） */
const effectOn = $derived(
	beat
		? inEffectWindow(effects, beatTriggerTime(beat, player.stageTime))
		: false,
);

onMount(() => {
	visible = new URLSearchParams(location.search).has("debug");
});

// 面板里的 offset 从曲目 frontmatter 起算；舞台曲目登记之后才知道真实值
let offsetInitialized = $state(false);
$effect(() => {
	if (!visible || offsetInitialized || !track) return;

	offsetMs = Math.round(player.stageOffset * 1000);
	offsetInitialized = true;
});

// offset 实时生效：歌词、光晕、节拍器读的都是 player.offset
$effect(() => {
	if (!visible || !offsetInitialized) return;
	player.setOffsetOverride(offsetMs / 1000);
});

function nudge(delta: number): void {
	offsetMs = Math.max(0, offsetMs + delta);
	lastClickAt = Number.NaN;
}

async function copyOffset(): Promise<void> {
	try {
		await navigator.clipboard.writeText(String(offsetMs));
		copied = true;
		if (copiedTimer) clearTimeout(copiedTimer);
		copiedTimer = setTimeout(() => {
			copied = false;
		}, 1500);
	} catch {
		copied = false;
	}
}

// ── 节拍器 ────────────────────────────────────────────────
/** 短促的 click：峰值需足够高，才能从音乐中分辨出来 */
function click(when: number, accent: boolean): void {
	if (!ctx) return;

	const osc = ctx.createOscillator();
	const gain = ctx.createGain();
	osc.type = "square";
	osc.frequency.value = accent ? 1760 : 1175;
	gain.gain.setValueAtTime(0.0001, when);
	gain.gain.exponentialRampToValueAtTime(accent ? 0.7 : 0.45, when + 0.003);
	gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.09);
	osc.connect(gain);
	gain.connect(ctx.destination);
	osc.start(when);
	osc.stop(when + 0.1);
}

/** 提前排程，避免 setInterval 抖动影响落点 */
function schedule(): void {
	if (ctx?.state !== "running") return;

	// 采样与播放状态无关：暂停期间也需要让延迟值先完成收敛
	tickCount += 1;
	if (latencySamples <= WARMUP_SAMPLES || tickCount % SAMPLE_EVERY === 0) {
		sampleLatency();
	}

	if (!track || !player.stagePlaying || !track.bpm) return;

	const spb = 60 / track.bpm;
	const now = player.stageTime;

	// 拖动或暂停会使时间轴跳变；不重算时旧的 lastClickAt 会阻止后续拍点排程
	if (Number.isFinite(lastNow) && Math.abs(now - lastNow) > 0.4) {
		lastClickAt = Number.NaN;
	}
	lastNow = now;

	const first = Math.floor((now - player.stageOffset) / spb);
	// click 排入图谱后仍需经过一段输出延迟才真正出声，不做补偿时它会持续晚于听到的音乐；
	// 该差值不应计入 offset——offset 只描述节拍在音频中的位置。
	const lead = contextLatency(ctx);

	// 面板读数：click 使用当前时刻的输出延迟，视觉则读取平滑后的 player.latency；
	// 两者不一致时 click 会相对视觉偏早或偏晚（差值见面板的 click vs 视觉一行）
	const leadNow = Math.round(lead * 1000);
	if (leadNow !== clickLeadMs) clickLeadMs = leadNow;

	// 只排程尚未到达的拍点：允许补排迟到拍点会使同一拍被排程两次，听起来像一次双击
	for (let index = first + 1; index <= first + 3; index++) {
		const at = player.stageOffset + index * spb;
		const delta = at - now;
		if (delta <= 0 || delta > 0.3) continue;
		if (Math.abs(at - lastClickAt) < 0.02) continue;

		const inBar = ((index % BEATS_PER_BAR) + BEATS_PER_BAR) % BEATS_PER_BAR;
		// 减去提前量后落在过去时刻时立即出声（仅在刚开始播放或刚拖动时发生），不应丢弃该拍
		click(
			Math.max(ctx.currentTime, ctx.currentTime + delta - lead),
			inBar === 0,
		);
		lastClickAt = at;
	}
}

/**
 * 读取一次输出延迟。
 * 刚 resume 的 context 前几次读到的值通常尚未稳定，因此这几次直接采用读数值，
 * 之后再做指数平滑——否则一个偏小的初始值会使整段播放停留在错误的补偿量上。
 */
function sampleLatency(): void {
	if (!ctx) return;

	const raw = contextLatency(ctx);
	if (!Number.isFinite(raw) || raw <= 0) return;

	latencySamples += 1;
	const previous = player.measuredLatency;
	const next =
		latencySamples <= WARMUP_SAMPLES ? raw : previous * 0.75 + raw * 0.25;

	if (Math.abs(next - previous) < 0.001) return;
	player.setLatency(next);
}

async function toggleMetronome(): Promise<void> {
	if (metronome) {
		metronome = false;
		if (timer) clearInterval(timer);
		timer = undefined;
		return;
	}

	ctx ??= new AudioContext();
	await ctx.resume();
	latencySamples = 0;
	tickCount = 0;
	sampleLatency();
	lastClickAt = Number.NaN;
	lastNow = Number.NaN;
	metronome = true;
	timer = setInterval(schedule, 40);
}

onDestroy(() => {
	if (timer) clearInterval(timer);
	if (copiedTimer) clearTimeout(copiedTimer);
	void ctx?.close();
	// 面板中的 offset 仅为临时调试值：离开页面（或移除 ?debug=1）时撤除，
	// 否则它会残留到下一首曲目，使节拍环沿用上一首的 offset
	player.setOffsetOverride(null);
});
</script>

{#if visible}
	<div class="card-base timing p-4">
		<div class="timing-strong mb-3 text-base font-bold">timing 校准</div>

		<div class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 font-mono text-sm tabular-nums text-(--content-meta)">
			<span>播放位置</span>
			<span class="timing-strong">{(player.stageTime * 1000).toFixed(0)} ms</span>
			<span>offset</span>
			<span class="text-(--primary)">{offsetMs} ms</span>
			<span>bpm</span>
			<span>{track?.bpm ?? "-"}</span>
			<span>输出延迟</span>
			<span>
				{player.measuredLatency > 0
					? `${(player.measuredLatency * 1000).toFixed(0)} ms`
					: "未测"}
				{player.manualOffset !== 0
					? `（手动 ${player.manualOffset > 0 ? "+" : ""}${(player.manualOffset * 1000).toFixed(0)} ms）`
					: ""}
			</span>
			<span>click 提前</span>
			<span>{clickLeadMs > 0 ? `${clickLeadMs} ms` : "未测"}</span>
			<span>click vs 视觉</span>
			<span>
				{clickLeadMs > 0
					? `${clickLeadMs - Math.round(player.latency * 1000)} ms`
					: "-"}
			</span>
			<span>节拍</span>
			<span>
				{#if beat}
					#{beat.beat}　phase {beat.phase.toFixed(2)}　下一拍 {(beat.nextIn * 1000).toFixed(0)} ms
				{:else}
					-
				{/if}
			</span>
			<span>特效区间</span>
			<span>{effects.length === 0 ? "全曲" : effectOn ? "开" : "关"}</span>
		</div>

		<div class="mt-3 flex flex-wrap items-center gap-2">
			<button type="button" class="timing-btn" onclick={() => nudge(-5)}>−5ms</button>
			<button type="button" class="timing-btn" onclick={() => nudge(-1)}>−1ms</button>
			<button type="button" class="timing-btn" onclick={() => nudge(1)}>+1ms</button>
			<button type="button" class="timing-btn" onclick={() => nudge(5)}>+5ms</button>
			<button
				type="button"
				class="timing-btn"
				onclick={() => void copyOffset()}
			>{copied ? "已复制" : "复制 offset"}</button>
		</div>

		<div class="mt-3 flex items-center gap-3">
			<div class="flex gap-1.5" aria-hidden="true">
				{#each cells as cell (cell)}
					{@const lit = cell === cellIndex ? flash : 0}
					<span
						class="beat-cell"
						class:beat-cell--accent={cell === 0}
						class:beat-cell--on={lit > 0.02}
						style="opacity:{0.14 + 0.86 * lit};transform:scaleY({(0.6 + 0.4 * lit).toFixed(3)})"
					></span>
				{/each}
			</div>

			<button
				type="button"
				class="timing-btn"
				data-on={metronome}
				onclick={() => void toggleMetronome()}
			>
				节拍器{metronome ? " 开" : " 关"}
			</button>
		</div>
	</div>
{/if}

<style>
	/* 面板位于 .music-host 内，直接使用该作用域的 --music-ink（--deep-text 在深色模式下
	   没有重新定义，始终为深色墨，不可使用） */
	.timing {
		color: var(--content-meta);
	}

	.timing-strong {
		color: var(--music-ink);
	}

	.timing-btn {
		padding: 0.2rem 0.6rem;
		border: 1px solid var(--line-divider);
		border-radius: 0.5rem;
		font-size: 0.8125rem;
		font-weight: 500;
		white-space: nowrap;
		transition:
			background-color 150ms ease,
			color 150ms ease;
	}

	.timing-btn:hover {
		background-color: var(--btn-plain-bg-hover);
	}

	.timing-btn[data-on="true"] {
		border-color: transparent;
		background-color: var(--primary);
		color: #fff;
	}

	:global(.dark) .timing-btn[data-on="true"] {
		color: rgb(0 0 0 / 0.7);
	}

	.beat-cell {
		display: block;
		width: 1.6rem;
		height: 2.25rem;
		border-radius: 0.35rem;
		background: var(--primary);
		will-change: opacity, transform;
	}

	/* 小节第一拍：底色更淡，点亮时更实，用于与其余拍位区分 */
	.beat-cell--accent {
		background: color-mix(in oklab, var(--primary) 55%, transparent);
	}

	.beat-cell--accent.beat-cell--on {
		background: var(--primary);
	}
</style>
