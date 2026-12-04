<script lang="ts">
import { onMount, untrack } from "svelte";
import { toCanvasColor } from "@/utils/color-utils";
import {
	contextLatency,
	ensureAnalyser,
	getAnalyser,
	isAnalyserUnavailable,
} from "./audio-context";
import { player } from "./player.svelte";

/**
 * 横向频谱（canvas）
 *
 * 仅在播放期间绘制；暂停后继续运行短暂时间使竖条自然回落，随后停止，不常驻 rAF。
 * 移出视口（移动端切换到歌词屏、页面滚动）时由 IntersectionObserver 直接暂停。
 *
 * 使用 canvas 而非大量 DOM 元素：逐帧写入大量 div 的 height 会触发布局重排，
 * 移动端因此掉帧；canvas 的单次重绘开销可以忽略。
 *
 * props 的默认值与 `musicVisualizerConfig` 保持一致：单曲页总会展开并传入完整配置，
 * 默认值仅在不带配置单独使用 `<Spectrum />` 时生效；两套取值不一致会让人误以为配置修改未生效。
 */
let {
	bars = 32,
	height = 48,
	color = "",
	smoothing = 0.05,
	peakDecay = 0.02,
	floor = 0.05,
	curve = 1.8,
	fftSize = 4096,
	reflect = 0.4,
}: {
	bars?: number;
	height?: number;
	color?: string;
	smoothing?: number;
	peakDecay?: number;
	/** 噪声底（0~1）：电平低于该值的频段视为静音，不产生高度 */
	floor?: number;
	/** 压缩曲线（>1 时压缩更强）：增大可拉开高低频段的差距 */
	curve?: number;
	fftSize?: number;
	/** 倒影高度占柱高的比例，取 0 时不绘制倒影 */
	reflect?: number;
} = $props();

/**
 * 竖条数量与画布几何只在挂载时读取一次配置值。
 *
 * `levels` / `peaks` 是按 `count` 预分配的定长数组，运行期修改 props 不会重建，
 * 因此「只读取一次」是正确的语义。用 `untrack` 显式表达该意图，同时消除 Svelte 的
 * `state_referenced_locally` 警告（该警告提示普通读取只捕获当下值、后续不再跟随）。
 */
const count = untrack(() => Math.max(8, Math.min(96, Math.round(bars))));
const barHeight = untrack(() => Math.max(8, height));
const reflectHeight = untrack(() =>
	Math.max(0, barHeight * Math.min(1.5, Math.max(0, reflect))),
);
const totalHeight = barHeight + reflectHeight;

/**
 * 分析窗口（dB）。AnalyserNode 的默认窗口上限偏低，音乐低频峰经常越过上限被 clamp
 * 为满值，之后动态信息全部丢失——表现为靠前的若干根竖条长期顶在最大高度。
 */
const MIN_DB = -90;
const MAX_DB = -6;

/** 频段范围：低于下限的成分只有 DC 与次声波，且该处频率分辨率不足 */
const MIN_HZ = 40;
const MAX_HZ = 11000;

/**
 * 静音判定阈值：低于该值视为没有内容，仅用于判定暂停后电平已回落、可以停止 rAF。
 *
 * 该阈值只服务于「停止循环」这一件事，不参与决定单根竖条是否绘制：竖条高度直接取自
 * 实际电平，不足一个像素时自然不可见，不设最小高度，安静段因此不会闪烁。
 */
const ZERO_LEVEL = 0.01;

let host: HTMLDivElement | undefined = $state();
let canvas: HTMLCanvasElement | undefined = $state();
let failed = $state(isAnalyserUnavailable());
let onScreen = $state(true);

let ctx: CanvasRenderingContext2D | null = null;
let analyser: AnalyserNode | null = null;
let freq: Uint8Array | null = null;
/** 每根竖条覆盖的 bin 区间，扁平存成 [from0, to0, from1, to1, ...] */
let bands = new Int32Array(0);
const levels = new Float32Array(count);
const peaks = new Float32Array(count);

let cssWidth = 0;
let fill = "#888";
/** 上次重读主题色的时刻（毫秒），用于在 draw 里做节流兜底 */
let colorSyncedAt = 0;
/** 倒影的淡出渐变：用 destination-out 擦除下半部分，仅保留靠近基线的反光 */
let fade: CanvasGradient | null = null;
let raf = 0;
let lastFrame = 0;

/** off = 不绘制；run = 播放中；settle = 暂停后等待竖条回落 */
const mode = $derived(
	failed || !onScreen ? "off" : player.stagePlaying ? "run" : "settle",
);

/**
 * 按真实采样率把频段按对数分配给 count 根竖条。
 * 不采用 `binCount ** (i/count)` 这类纯数学映射：低频处每段宽度不足一个 bin，
 * 靠前的若干根竖条会落入同一个 bin，高度完全相同并同时饱和。
 */
function rebuildBands(binCount: number, sampleRate: number): void {
	const nyquist = sampleRate / 2;
	const toBin = (hz: number): number => (hz / nyquist) * binCount;
	const maxHz = Math.min(MAX_HZ, nyquist * 0.95);
	const ratio = maxHz / MIN_HZ;

	bands = new Int32Array(count * 2);

	for (let i = 0; i < count; i += 1) {
		const low = MIN_HZ * ratio ** (i / count);
		const high = MIN_HZ * ratio ** ((i + 1) / count);
		// floor/ceil 保证每段至少覆盖一个 bin
		const from = Math.max(1, Math.floor(toBin(low)));
		const to = Math.max(from + 1, Math.ceil(toBin(high)));
		bands[i * 2] = from;
		bands[i * 2 + 1] = Math.min(binCount, to);
	}
}

function resize(): void {
	const element = canvas;
	const parent = host;
	if (!element || !parent) return;

	const width = parent.clientWidth;
	if (width <= 0) return;

	const dpr = Math.min(2, window.devicePixelRatio || 1);
	cssWidth = width;
	element.width = Math.round(width * dpr);
	element.height = Math.round(totalHeight * dpr);

	ctx = element.getContext("2d");
	if (!ctx) return;
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

	refreshColor();

	// 倒影淡出：从基线完全透明 → 底部完全擦除
	if (reflectHeight > 0) {
		fade = ctx.createLinearGradient(0, barHeight, 0, totalHeight);
		fade.addColorStop(0, "rgba(0, 0, 0, 0)");
		fade.addColorStop(1, "rgba(0, 0, 0, 1)");
	} else {
		fade = null;
	}
}

/**
 * 重新读取一次画布颜色。
 *
 * canvas 不会随 CSS 变量自动更新，仅在尺寸变化时读取一次并不充分：切换明暗主题
 * （修改 `<html>` 的 class）与拖动色相（`--hue` 写在 `<html>` 的内联 style 上）
 * 都不触发 resize，颜色会停留在旧值——表现为只有刷新页面之后才会变色。
 */
function refreshColor(): void {
	const element = canvas;
	if (!element) return;

	// 主题色为 oklch()：canvas 对它的支持不保证（不支持时 fillStyle 被静默忽略、
	// 颜色停留在旧值，表现为更换主题色未生效），因此先转换为 rgb() 再保存
	fill = toCanvasColor(getComputedStyle(element).color);
}

function draw(): void {
	if (!ctx || cssWidth <= 0) return;

	// 主题色（拖动色相 / 切换明暗）随时可能变化，canvas 不会自行跟随 CSS 变量。
	// MutationObserver 负责即时刷新；此处再补充一层兜底，限制为每秒最多重读一次
	// 计算色，遗漏事件（或仅在暂停期间修改主题）时，恢复绘制后也能自行校正。
	const now = performance.now();
	if (now - colorSyncedAt >= 1000) {
		colorSyncedAt = now;
		refreshColor();
	}

	ctx.clearRect(0, 0, cssWidth, totalHeight);
	ctx.fillStyle = fill;

	// 竖条较窄、间隔较宽，视觉上更轻量
	const slot = cssWidth / count;
	const gap = Math.max(1, slot * 0.45);
	const barWidth = Math.max(1, slot - gap);
	const xOf = (i: number): number => i * slot + gap / 2;

	ctx.globalAlpha = 0.9;
	for (let i = 0; i < count; i += 1) {
		// 高度取真实电平，不设最小高度：安静段竖条平滑收缩到亚像素后自然不可见，
		// 不会在阈值附近出现「有时绘制、有时不绘制」的闪烁
		const h = levels[i] * barHeight;
		if (h < 0.5) continue;
		ctx.fillRect(xOf(i), barHeight - h, barWidth, h);
	}

	// 峰值：悬在竖条上方的一小段短线。峰值过低时不绘制，
	// 否则一条固定高度的横线会在底部突然出现或消失
	ctx.globalAlpha = 1;
	for (let i = 0; i < count; i += 1) {
		const peakY = peaks[i] * barHeight;
		if (peakY < 4) continue;
		ctx.fillRect(xOf(i), Math.max(0, barHeight - peakY - 3), barWidth, 2);
	}

	// 倒影：把竖条以基线为轴镜像绘制到下方，再用渐变降低其不透明度
	if (reflectHeight > 0) {
		ctx.globalAlpha = 0.4;
		ctx.save();
		ctx.translate(0, barHeight * 2);
		ctx.scale(1, -1);
		for (let i = 0; i < count; i += 1) {
			const h = levels[i] * barHeight;
			if (h < 0.5) continue;
			ctx.fillRect(xOf(i), barHeight - h, barWidth, h);
		}
		ctx.restore();
		ctx.globalAlpha = 1;

		if (fade) {
			ctx.globalCompositeOperation = "destination-out";
			ctx.fillStyle = fade;
			ctx.fillRect(0, barHeight, cssWidth, reflectHeight);
			ctx.globalCompositeOperation = "source-over";
			ctx.fillStyle = fill;
		}
	}
}

function tick(now: number): void {
	raf = 0;
	// dt 归一化为以单帧为单位，并设上限，防止切回标签页时一次跳完
	const dt = lastFrame > 0 ? Math.min(3, (now - lastFrame) / 16.667) : 1;
	lastFrame = now;

	if (analyser && freq && player.stagePlaying) {
		analyser.getByteFrequencyData(freq);
		const span = Math.max(0.001, 1 - floor);

		for (let i = 0; i < count; i += 1) {
			const from = bands[i * 2];
			const to = bands[i * 2 + 1];

			// 取段内均值而非最大值：字节频谱中多数 bin 处于高位，
			// 取最大值会使每根竖条都达到满值，视觉高度趋于一致
			let sum = 0;
			for (let b = from; b < to; b += 1) sum += freq[b];
			const mean = sum / Math.max(1, to - from) / 255;

			// 先减去噪声底，再应用压缩曲线，拉开高位区间的差异
			const shaped = Math.max(0, mean - floor) / span;
			const target = Math.min(1, shaped ** curve);

			// 上升快、下落慢，瞬态变化更明显
			const rate = (target > levels[i] ? 0.55 : 0.2) * dt;
			levels[i] += (target - levels[i]) * Math.min(1, rate);
		}
	} else {
		for (let i = 0; i < count; i += 1) {
			levels[i] += (0 - levels[i]) * Math.min(1, 0.12 * dt);
		}
	}

	let idle = true;
	for (let i = 0; i < count; i += 1) {
		peaks[i] = Math.max(levels[i], peaks[i] - peakDecay * dt);
		if (levels[i] >= ZERO_LEVEL || peaks[i] >= ZERO_LEVEL) idle = false;
	}

	draw();

	// 暂停后电平回落完成即停止循环，不常驻 rAF；停止之前清空画布，
	// 避免最后一帧的残余竖条与峰值线留在画面上（暂停时看起来像频谱没有消失）
	if (!player.stagePlaying && idle) {
		clearCanvas();
		return;
	}
	raf = requestAnimationFrame(tick);
}

function start(): void {
	if (raf || !canvas) return;
	// 恢复绘制前先重读一次颜色：暂停期间变更的主题色可立即生效，不必等待兜底的节流周期
	refreshColor();
	lastFrame = 0;
	raf = requestAnimationFrame(tick);
}

function stop(): void {
	if (raf) cancelAnimationFrame(raf);
	raf = 0;
}

/** 整块清空画布（暂停且电平回落完成后调用，避免残留最后一帧的内容） */
function clearCanvas(): void {
	if (!ctx || cssWidth <= 0) return;
	ctx.clearRect(0, 0, cssWidth, totalHeight);
}

function setup(): void {
	const element = player.element;
	if (!element) return;

	const node = ensureAnalyser(element);
	if (!node) {
		failed = true;
		return;
	}

	// 媒体输出经过的就是该图谱，因此把它的输出延迟作为自动估计交给播放器
	// （若已有实测值，播放器会忽略该估计）
	player.estimateLatency(contextLatency(node.context));

	analyser = node;
	analyser.fftSize = Math.max(512, Math.min(32768, fftSize));
	analyser.minDecibels = MIN_DB;
	analyser.maxDecibels = MAX_DB;
	analyser.smoothingTimeConstant = smoothing;

	rebuildBands(analyser.frequencyBinCount, analyser.context.sampleRate);
	freq = new Uint8Array(analyser.frequencyBinCount);
	resize();
}

$effect(() => {
	const current = mode;

	if (current === "off") {
		stop();
		return;
	}

	// 建图必须在用户手势之后（点播放），否则 context 是 suspended 的
	if (current === "run" && !analyser) setup();
	start();

	return stop;
});

onMount(() => {
	const parent = host;
	if (!parent) return;

	const resizeObserver = new ResizeObserver(() => resize());
	resizeObserver.observe(parent);

	const intersectionObserver = new IntersectionObserver(
		(entries) => {
			const entry = entries[0];
			if (entry) onScreen = entry.isIntersecting;
		},
		{ threshold: 0 },
	);
	intersectionObserver.observe(parent);

	// 主题色变化：切换明暗主题修改的是 <html> 的 class，拖动色相修改的是 <html> 的内联 style
	let colorPending = false;
	const themeObserver = new MutationObserver(() => {
		if (colorPending) return;
		colorPending = true;
		requestAnimationFrame(() => {
			colorPending = false;
			refreshColor();
			// 暂停时 rAF 已停止，画布不会自行重绘：此处补画一帧使颜色立即跟随，
			// 否则要等到下次播放或 resize 才会更新
			if (!raf) draw();
		});
	});
	themeObserver.observe(document.documentElement, {
		attributes: true,
		attributeFilter: ["class", "style"],
	});

	return () => {
		resizeObserver.disconnect();
		intersectionObserver.disconnect();
		themeObserver.disconnect();
		stop();
	};
});
</script>

{#if !failed}
	<div
		class="spectrum"
		bind:this={host}
		style:--spectrum-height={`${totalHeight}px`}
		style:--spectrum-color={color || undefined}
		aria-hidden="true"
	>
		<canvas bind:this={canvas}></canvas>
	</div>
{/if}

<style>
	/*
	 * 宽度收窄到与进度条对齐：进度条所在行左右各有一段时间文字，
	 * 使频谱与滑条两端齐平，二者在视觉上归属同一组。
	 */
	.spectrum {
		width: calc(100% - 4.4rem);
		height: var(--spectrum-height, 45px);
		margin-inline: auto;
		flex-shrink: 0;
		color: var(--spectrum-color, var(--music-accent));
	}

	.spectrum canvas {
		display: block;
		width: 100%;
		height: 100%;
	}
</style>
