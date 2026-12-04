<script lang="ts">
import { flushSync, onDestroy, onMount } from "svelte";
import StateMessage from "@/components/common/StateMessage.svelte";
import {
	findActiveIndex,
	LYRIC_LEAD_MS,
	type LyricLine,
	type LyricSpan,
} from "@/utils/lrc";
import { paintGradients } from "@/utils/lyric-paint";
import {
	animateScrollTop,
	cancelScrollTop,
	scrollTweenDuration,
} from "@/utils/scroll-tween";
import { readStored, writeStored } from "@/utils/storage-utils";
import { player } from "./player.svelte";

/**
 * 歌词栏（纯展示）
 *
 * 只把播放进度映射成歌词状态，不接收点击、滚轮和触摸：位置完全由进度决定，
 * 进度只能从播放条调整，因此页面滚动与移动端左右滑动都能穿透这块区域。
 * 容器裁剪溢出内容，但保留程序化滚动能力，自动居中依赖这一点。
 *
 * 数据流：
 *   `lrc.ts` 解析出的行 → 按播放时间定位当前行 → 当前行内按段计算填充进度
 *   → 按实测字宽把进度分给正片与标点 → 渲染逐字渐变 → 将当前行滚入可视区域中央。
 *
 * 时间基准：
 *   歌词相关的判断统一读取 `lyricTime`（播放时间加上 `LYRIC_LEAD_MS` 的感知提前量），
 *   与导航栏播放器共用同一提前量，避免两处显示不同步。
 *
 * 渲染约定：
 *   各行字号与行距固定，当前行只改变颜色并做轻微缩放，所以切行不会触发整列重排；
 *   未唱文字使用中性灰、已唱使用行色，逐字填充通过文字裁切渐变实现。
 */
let {
	lines,
	plainColors = false,
}: { lines: LyricLine[]; plainColors?: boolean } = $props();

type Align = "left" | "center" | "right";

const ALIGN_OPTIONS: { value: Align; label: string; path: string }[] = [
	{ value: "left", label: "左对齐", path: "M2 4h12M2 8h8M2 12h10" },
	{ value: "center", label: "居中", path: "M2 4h12M4 8h8M3 12h10" },
	{ value: "right", label: "右对齐", path: "M2 4h12M6 8h8M4 12h10" },
];

const ALIGN_KEY = "music-lyrics-align";
const TRANSLATION_KEY = "music-lyrics-translation";
const WORD_MODE_KEY = "music-lyrics-word-mode";

let box: HTMLDivElement | undefined = $state();
let align = $state<Align>("center");
let showTranslation = $state(true);
/**
 * 逐字歌词模式。
 *
 * 开启：带 `<...>` 时间的段按标记时间逐段填充；没有标记的行整行扫过。
 * 关闭：各段到达其时间点即点亮，不显示扫过效果。
 */
let wordMode = $state(true);
/** 列表上下留白：取可视高度的一半，使首尾行也能滚到正中 */
let gutter = $state(0);

// 感知提前量统一在 lrc.ts 定义，导航栏播放器共用同一个值
const lyricTime = $derived(player.stageTime + LYRIC_LEAD_MS / 1000);

/**
 * 逐字行提前进入「当前行」状态的时间。
 *
 * 只提前行状态（换色 / 缩放 / 居中 / 滚动），逐段点亮仍按各自时间；
 * 没有逐字时间的首段也仍在行时间才开始。整句先切换到当前行状态，再开始逐字填充。
 */
const LINE_ARRIVE_LEAD_MS = 250;

const hasTranslation = $derived(
	lines.some((line) => line.translation.length > 0),
);

const activeIndex = $derived(findActiveIndex(lines, lyricTime));

/** 这一行是否为「逐字行」：多段且其中至少一段带 `<...>` 时间 */
function hasWordTiming(line: LyricLine): boolean {
	return line.spans.length > 1 && line.spans.some((span) => span.t !== null);
}

/** 译文的渲染片段：没写涂装时退化成一段纯文本，颜色跟随本行 */
function translationSpansFor(line: LyricLine): LyricSpan[] {
	const spans = line.translationSpans;
	if (spans && spans.length > 0) return spans;
	return [{ text: line.translation, lead: "", tail: "", t: null, color: "" }];
}

/**
 * 「当前行」= 高亮并居中的那一行。
 *
 * 第一句开始前 `activeIndex` 为负（前奏较长时），直接沿用会使整屏灰字停在上端，
 * 表现为高亮未生效；因此将其夹到第一行，开场即把首句视为当前行。
 *
 * 逐字行额外提前 `LINE_ARRIVE_LEAD_MS` 进入当前行状态（只在它自己的行时间之前生效），
 * 普通行仍按行时间切换。
 */
const currentIndex = $derived.by(() => {
	if (lines.length === 0) return -1;

	let index = activeIndex;
	while (index + 1 < lines.length) {
		const next = lines[index + 1];
		if (!hasWordTiming(next)) break;
		if (next.t - LINE_ARRIVE_LEAD_MS / 1000 > lyricTime) break;
		index += 1;
	}

	return Math.max(0, index);
});

/** 没有逐字时间的行：整行从左到右扫过所用的时长 */
const UNTIMED_LINE_SWEEP_S = 0.6;

/** 最后一段既没有下一段时间戳、行尾也没有结束时间时，用它自己的固定时长收尾 */
const LAST_SPAN_SWEEP_S = 0.5;

/**
 * 一段里「前导装饰 / 正片 / 后置装饰」的实际字宽（像素）。
 *
 * 扫过按实际宽度推进：标点占自己宽度的比例、速度与正片一致；纯空格的宽度不计入，
 * 不参与时间分配（空格不可见，计入只会让相邻文字提前填完）。
 */
type SpanMetrics = {
	lead: number;
	core: number;
	tail: number;
};

/**
 * 当前行的字宽测量结果。
 *
 * 用 canvas 的 `measureText` 而不是量 DOM：不触发重排，也不受当前行缩放与
 * 换行位置影响。只量当前行——其余行不参与逐字扫过。
 *
 * `line` 记下量的是哪一行：切行时 DOM 先更新、测量 effect 后跑，这一小段里
 * 不能拿上一行的宽度去算新行（索引对得上但宽度是错的）。
 */
let spanMetrics = $state<{ line: number; items: SpanMetrics[] }>({
	line: -1,
	items: [],
});

/** 字体加载完成会改变量出来的宽度，这个计数变化时让测量重跑一遍 */
let metricsEpoch = $state(0);

let measureContext: CanvasRenderingContext2D | null = null;

/** 用给定字体量一段文字的宽度（含空格的前进宽度） */
function textWidth(font: string, text: string): number {
	if (!text) return 0;
	if (!measureContext) {
		measureContext = document.createElement("canvas").getContext("2d");
	}
	if (!measureContext) return 0;
	measureContext.font = font;
	return measureContext.measureText(text).width;
}

// 切行、开关逐字、字体加载完成时重新量当前行：给 `spanFills` 提供字宽比例
$effect(() => {
	const index = currentIndex;
	// 读取该值，把字体更新登记为依赖项
	const epoch = metricsEpoch;
	const word = wordMode;
	const line = lines[index];
	const container = box;

	void epoch;

	if (!line || !word || !container) {
		spanMetrics = { line: index, items: [] };
		return;
	}

	const text = container.querySelector<HTMLElement>(
		`[data-index="${index}"] .text`,
	);
	if (!text) {
		spanMetrics = { line: index, items: [] };
		return;
	}

	const style = getComputedStyle(text);
	const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;

	spanMetrics = {
		line: index,
		items: line.spans.map((span) => ({
			lead: span.lead.trim() ? textWidth(font, span.lead) : 0,
			core: textWidth(font, span.text),
			tail: span.tail.trim() ? textWidth(font, span.tail) : 0,
		})),
	};
});

/** 把进度夹到 0..1 */
function clamp01(value: number): number {
	return Math.min(1, Math.max(0, value));
}

/** 进度 → 填充状态（CSS 用） */
function fillStateOf(progress: number): "sung" | "unsung" | "filling" {
	if (progress >= 1) return "sung";
	if (progress <= 0) return "unsung";
	return "filling";
}

/** 当前行一段的填充进度 */
type SpanFill = {
	/** 前导装饰的局部填充进度 */
	lead: number;
	/** 正片的填充进度 */
	core: number;
	/** 尾部装饰的局部填充进度 */
	tail: number;
};

/**
 * 当前行各段的填充进度，逐字渐变的驱动数据。
 *
 * 段与段之间线性推进，保证填充到某段时正好到达它的时间点（逐段填充的常规做法）。
 * 最后一段优先使用行尾单独写的时间戳作为终点，没有则按固定时长收尾；
 * 整行没有逐字时间时只有一段，从行时间开始扫过。
 *
 * 段内再按实测字宽把进度分给「装饰 / 正片 / 装饰」三块：同一时刻扫过的是同一个
 * 宽度位置，因此标点与正片共用同一填充前沿，不会各自扫一遍。
 */
const spanFills = $derived.by<SpanFill[]>(() => {
	const line = lines[currentIndex];
	if (!line || !wordMode) return [];

	const timed = line.spans.some((span) => span.t !== null);
	const starts = line.spans.map((span) => span.t ?? line.t);
	const fallback = timed ? LAST_SPAN_SWEEP_S : UNTIMED_LINE_SWEEP_S;

	return starts.map((start, index) => {
		const next = starts[index + 1];
		const end =
			next !== undefined && next > start
				? next
				: line.end !== null && line.end > start
					? line.end
					: start + fallback;
		const duration = Math.max(end - start, 0.001);
		const progress = clamp01((lyricTime - start) / duration);

		const metrics =
			spanMetrics.line === currentIndex ? spanMetrics.items[index] : undefined;
		const lead = metrics?.lead ?? 0;
		const core = metrics?.core ?? 0;
		const tail = metrics?.tail ?? 0;
		const total = lead + core + tail;

		// 尚未量到宽度（首帧 / 拿不到 canvas）时退回「整段同一个进度」：
		// 与测量后的差异仅在标点部分，切行时不可见
		if (total <= 0) return { lead: progress, core: progress, tail: progress };

		const at = progress * total;

		return {
			lead: lead > 0 ? clamp01(at / lead) : 1,
			core: core > 0 ? clamp01((at - lead) / core) : 1,
			tail: tail > 0 ? clamp01((at - lead - core) / tail) : 1,
		};
	});
});

// 切页会重建 island，显示偏好保存在本地
onMount(() => {
	const savedAlign = readStored(ALIGN_KEY);
	if (
		savedAlign === "left" ||
		savedAlign === "center" ||
		savedAlign === "right"
	) {
		align = savedAlign;
	}
	if (readStored(TRANSLATION_KEY) === "0") showTranslation = false;
	if (readStored(WORD_MODE_KEY) === "0") wordMode = false;

	// 首次布局完成后再量一次；字体替换会改变行宽，加载完成时补量
	requestAnimationFrame(() => measureAllPaint());
	if (typeof document !== "undefined" && document.fonts) {
		document.fonts.ready
			.then(() => {
				measureAllPaint();
				// 字体没加载完时量到的是回退字体的宽度，让逐字扫过的测量重跑一遍
				metricsEpoch += 1;
			})
			.catch(() => {});
	}
});

function setAlign(value: Align): void {
	align = value;
	writeStored(ALIGN_KEY, value);
}

/**
 * 当前行缩放的 transform-origin：贴住对齐的那一侧。
 *
 * 行是满宽块，缩放默认以中心为原点；左对齐时整行会向内缩进一段，
 * 因此 origin 跟随 `align`，左对齐与右对齐时文字边缘保持不动。
 */
function lineOrigin(value: Align): string {
	if (value === "left") return "left center";
	if (value === "right") return "right center";
	return "center";
}

function toggleTranslation(): void {
	const container = box;
	const index = currentIndex;
	// 以当前行为轴做这次布局变化：先记录它切换前的屏幕位置
	const anchor = container?.querySelector<HTMLElement>(
		`[data-index="${index}"]`,
	);
	const beforeTop = anchor?.getBoundingClientRect().top ?? 0;

	// 状态写入 DOM 之后才能量到新布局
	flushSync(() => {
		showTranslation = !showTranslation;
	});

	writeStored(TRANSLATION_KEY, showTranslation ? "1" : "0");

	// 先一次性抵消整体位移（不补间）：视觉上表现为其余行向中心收拢或从中心散开，
	// 而不是整段滚过很长的距离。歌越靠后，当前行上方累积的高度越多，这一步越关键。
	if (container && anchor) {
		container.scrollTop += anchor.getBoundingClientRect().top - beforeTop;
	}

	// 再补齐当前行偏离中心的残余距离（通常不存在，仅在滚动位置被夹到边界时才有值）
	centerOn(index);

	// 译文的 `.tr-text` 是这次新增 / 移除的，整行渐变需要重新量一次宽度与偏移；
	// 等 DOM 更新后的下一帧再量
	requestAnimationFrame(() => measureAllPaint());
}

/** 逐字填充开关：只影响填充与颜色的呈现，不改变布局，因此不需要重新居中 */
function toggleWordMode(): void {
	wordMode = !wordMode;
	writeStored(WORD_MODE_KEY, wordMode ? "1" : "0");
}

// 容器高度变化时更新上下留白
$effect(() => {
	const container = box;
	if (!container) return;

	const observer = new ResizeObserver(() => {
		gutter = Math.round(container.clientHeight / 2);
		// 列宽变化会改变整行渐变的采样宽度
		measureAllPaint();
	});
	observer.observe(container);

	return () => observer.disconnect();
});

// 切页销毁时停止可能仍在运行的补间。
// onDestroy 在 SSR 阶段也会执行，此时 box 必然为空，不会访问服务端不存在的 cancelAnimationFrame。
onDestroy(() => {
	if (box) cancelScrollTop(box);
});

/**
 * 居中滚动到第 index 行所需的目标位置；行不存在时返回 null。
 *
 * 只依赖布局：当前行的 `transform` 缩放不参与布局，因此切行前后算出的目标一致，
 * 模板（算过渡时长）与 effect（真正滚动）可以共用同一次测量。
 */
function centerTarget(container: HTMLElement, index: number): number | null {
	const line = container.querySelector<HTMLElement>(`[data-index="${index}"]`);
	if (!line) return null;

	return Math.max(
		0,
		line.offsetTop - container.clientHeight / 2 + line.offsetHeight / 2,
	);
}

/**
 * 本次切行的过渡时长：滚动补间与当前行缩放共用，按滚动距离算出。
 *
 * 求值时机很重要：它必须在模板渲染时同步算出，并由每个 `.line` 的内联变量写出
 * （与 `data-active` 同一次属性写入），`transform` 过渡才会用本次的时长启动。
 * 若等到 `centerOn` 的 effect 再写、或写在祖先元素的变量上，浏览器已经用上一次
 * 切行的时长开始了过渡，缩放与滚动在第一次切行后会明显错开。
 */
const growMs = $derived.by(() => {
	const container = box;
	const index = currentIndex;
	if (!container || index < 0) return 600;

	const target = centerTarget(container, index);
	if (target === null) return 600;

	return scrollTweenDuration(target - container.scrollTop);
});

/** 把第 index 行滚到可视区域正中 */
function centerOn(index: number): void {
	const container = box;
	if (!container || index < 0) return;

	const target = centerTarget(container, index);
	if (target === null) return;

	// 时长由 `growMs` 派生值提供；切行时布局不变，目标只需测量一次
	animateScrollTop(container, target);
}

/** 测量一行文字里的整行横向渐变（行宽 + 每段偏移） */
function measurePaintText(text: HTMLElement): void {
	const parts = [
		...text.querySelectorAll<HTMLElement>(
			'[data-paint="true"][data-paint-axis="x"][data-paint-scope="line"]',
		),
	];

	for (const part of parts) part.style.removeProperty("--paint-x");
	if (parts.length === 0) {
		text.style.removeProperty("--paint-w");
		return;
	}

	const rects = parts.map((part) => part.getBoundingClientRect());
	const left = Math.min(...rects.map((rect) => rect.left));
	const right = Math.max(...rects.map((rect) => rect.right));
	if (right <= left) return;

	text.style.setProperty("--paint-w", `${(right - left).toFixed(1)}px`);
	parts.forEach((part, partIndex) => {
		part.style.setProperty(
			"--paint-x",
			`${(rects[partIndex].left - left).toFixed(1)}px`,
		);
	});
}

/**
 * 整行横向渐变的采样。
 *
 * 每个 span 是一段独立的背景盒子，要让整行呈现为一条连续渐变，
 * 需要把「这一行文字的总宽度」和「每段在行内的水平偏移」交给 CSS：
 *   `background-size` 取整行宽度与元素自身高度
 *   `background-position` 取该段偏移的负值
 * 仅对「整行 + 横向」的涂装有效，其余情况按本段宽度铺满即可。
 *
 * 行宽只在字体加载完成、列宽变化时才会变，因此在一次遍历中量完所有行，
 * 而不是只量当前行——进度条跳转后，前面的行同样处于「已唱」状态，
 * 未测量的行会退化为每段各自一条渐变，行内渐变不再连续。
 */
function measureAllPaint(): void {
	const container = box;
	if (!container) return;

	for (const text of container.querySelectorAll<HTMLElement>(
		".text, .tr-text",
	)) {
		measurePaintText(text);
	}
}

// 同一 island 内更换歌词（`lines` 变化）时 DOM 会整体重建，行宽与段偏移都要重新测量：
// 沿用上一首写下的 `--paint-w` / `--paint-x` 会让整行渐变错位。
$effect(() => {
	const list = lines;
	if (!box) return;

	// 读取行数，把 `lines` 的变化登记为依赖
	void list.length;
	measureAllPaint();
});

// 当前行或上下留白变化时重新居中
$effect(() => {
	const active = currentIndex;
	// 读取留白，使其变化时重新居中
	const padding = gutter;
	if (!box || active < 0 || padding <= 0) return;

	centerOn(active);
});

/**
 * 刚离开当前行的那一行。
 *
 * 渐变背景在未唱 / 非当前状态下不再绘制（否则灰字边缘会透出颜色），但需要与
 * 普通歌词一样淡到灰，因此在离开后的 `LEAVE_FADE_MS` 内给这一行补一段「渐变淡出」动画：
 * 动画期间渐变仍在、灰字同时淡入，动画结束时移除渐变，只剩纯灰。
 * 仅在真正发生「当前行 → 其他行」时加标记，首屏 / 重新挂载时不会出现闪烁。
 */
const LEAVE_FADE_MS = 220;
let leavingIndex = $state(-1);
let leaveTimer: ReturnType<typeof setTimeout> | undefined;
let trackedIndex = -1;

$effect(() => {
	const next = currentIndex;
	if (trackedIndex >= 0 && next !== trackedIndex) {
		leavingIndex = trackedIndex;
		if (leaveTimer) clearTimeout(leaveTimer);
		leaveTimer = setTimeout(() => {
			leavingIndex = -1;
		}, LEAVE_FADE_MS);
	}
	trackedIndex = next;
});

onDestroy(() => {
	if (leaveTimer) clearTimeout(leaveTimer);
});
</script>

<div
	class="lyrics-pane"
	data-plain-colors={plainColors ? "true" : undefined}
	style:--lyric-align={align}
	style:--line-origin={lineOrigin(align)}
>
	<div class="toolbar">
		<div class="group" role="group" aria-label="歌词对齐">
			{#each ALIGN_OPTIONS as option (option.value)}
				<button
					type="button"
					class="tool"
					aria-pressed={align === option.value}
					aria-label={option.label}
					onclick={() => setAlign(option.value)}
				>
					<svg viewBox="0 0 16 16" aria-hidden="true">
						<path d={option.path} />
					</svg>
				</button>
			{/each}
		</div>

		<span class="sep" aria-hidden="true"></span>
		<div class="group" role="group" aria-label="歌词显示">
			<button
				type="button"
				class="tool glyph"
				aria-pressed={wordMode}
				aria-label="逐字歌词"
				title={wordMode ? "关闭逐字歌词" : "开启逐字歌词"}
				onclick={toggleWordMode}>逐</button
			>
			{#if hasTranslation}
				<button
					type="button"
					class="tool glyph"
					aria-pressed={showTranslation}
					aria-label="翻译"
					title={showTranslation ? "隐藏翻译" : "显示翻译"}
					onclick={toggleTranslation}>译</button
				>
			{/if}
		</div>
	</div>

	{#if lines.length === 0}
		<div class="flex w-full flex-1 items-center justify-center">
			<StateMessage size="inline" title="暂无歌词" />
		</div>
	{:else}
		<div class="scroller" bind:this={box} aria-label="歌词" role="group">
			<div
				class="list"
				style:--lyric-gutter={`${gutter}px`}
				data-translation={showTranslation && hasTranslation}
			>
				{#each lines as line, index (index)}
					{@const isActive = index === currentIndex}
					{@const sungAll = index < currentIndex}
					{@const distance = Math.min(Math.abs(index - currentIndex), 5)}
					<!-- 歌曲配色关闭时（`plainColors`）不摘除涂装，而是把渐变替换为主题色（见下面
					     的 `[data-paint]` 覆盖规则）：替换在一次样式重算内完成，不会先退回段色再过渡 -->
					{@const linePaint = line.paint ? paintGradients(line.paint) : null}
					<!-- 只有已经过去的行才视为全部唱完；未来的行保持未唱，否则会在轮到它之前整行亮起 -->
					<div
						class="line"
						data-index={index}
						data-active={isActive}
						data-leaving={index === leavingIndex ? "true" : undefined}
						style:--distance={distance}
						style:--line-grow-ms={`${growMs}ms`}
						style:--line-color={plainColors
							? "var(--music-accent-strong)"
							: line.color || "var(--music-accent-strong)"}
						style:--paint-light={linePaint?.light}
						style:--paint-dark={linePaint?.dark}
					>
						<span class="text"
							>{#each line.spans as span, spanIndex (spanIndex)}
								{@const spanFill = spanFills[spanIndex]}
								<!-- 颜色只属于「当前行」：过去 / 未来的行即使写了涂装也回到中性灰，
								     与未写颜色的歌词完全一致，避免彩色行与灰行相邻时出现明显反差 -->
								{@const muted =
									(span.paint !== undefined || line.paint !== undefined) &&
									!isActive}
								<!-- 逐字模式才有扫过；关闭时整行在行时间一起点亮 -->
								{@const sweeping = isActive && wordMode}
								{@const coreFill = sweeping
									? (spanFill?.core ?? 0)
									: isActive
										? lyricTime >= line.t
											? 1
											: 0
										: sungAll
											? 1
											: 0}
								{@const leadFill = sweeping ? (spanFill?.lead ?? 0) : coreFill}
								{@const tailFill = sweeping ? (spanFill?.tail ?? 0) : coreFill}
								{@const coreState = muted ? "unsung" : fillStateOf(coreFill)}
								{@const leadState = muted ? "unsung" : fillStateOf(leadFill)}
								{@const tailState = muted ? "unsung" : fillStateOf(tailFill)}
								{@const spanPaint = span.paint}
								{@const spanPaintStyles = spanPaint
									? paintGradients(spanPaint)
									: null}
								<!-- 与整行相同的涂装直接继承行上的变量，避免每个 span 重复写亮 / 暗两套渐变 -->
								{@const ownPaint =
									spanPaint !== undefined && spanPaint !== line.paint}
								<!-- 空格与标点不并进正片的渐变盒子（见 lrc.ts 的 splitDeco），
								     但共享同一段扫过进度：按实测字宽分给三块，标点与正片以同一速度推进 -->
								<span
									class="span"
									style:--span-color={span.color || "inherit"}
									style:--paint-light={ownPaint ? spanPaintStyles?.light : undefined}
									style:--paint-dark={ownPaint ? spanPaintStyles?.dark : undefined}
									>{#if span.lead}<span
											class="deco"
											data-paint={spanPaint ? "true" : undefined}
											data-paint-axis={spanPaint?.axis}
											data-paint-scope={spanPaint?.scope}
											style:--span-fill={sweeping
												? `${(leadFill * 100).toFixed(2)}%`
												: undefined}
											data-fill={leadState}>{span.lead}</span
										>{/if}<span
										class="fill"
										data-paint={spanPaint ? "true" : undefined}
										data-paint-axis={spanPaint?.axis}
										data-paint-scope={spanPaint?.scope}
										style:--span-fill={sweeping
											? `${(coreFill * 100).toFixed(2)}%`
											: undefined}
										data-fill={coreState}>{span.text}</span
									>{#if span.tail}<span
											class="deco"
											data-paint={spanPaint ? "true" : undefined}
											data-paint-axis={spanPaint?.axis}
											data-paint-scope={spanPaint?.scope}
											style:--span-fill={sweeping
												? `${(tailFill * 100).toFixed(2)}%`
												: undefined}
											data-fill={tailState}>{span.tail}</span
										>{/if}</span
								>
							{/each}</span
						>
						{#if showTranslation && line.translation}
							<!-- 译文没有逐字时间：整行在行时间一起点亮。写 `{c:…}` 时按同样的
							     语法分段上色；没写就继承原文的涂装（渐变）或主题色 -->
							<span class="tr-text" data-sung={lyricTime >= line.t}
								>{#each translationSpansFor(line) as trSpan, trIndex (trIndex)}
									{@const trPaint = trSpan.paint ?? line.paint}
									{@const trOwn =
										trSpan.paint !== undefined && trSpan.paint !== line.paint}
									{@const trStyles =
										trOwn && trSpan.paint ? paintGradients(trSpan.paint) : null}
									<span
										class="fill"
										data-paint={trPaint ? "true" : undefined}
										data-paint-axis={trPaint?.axis}
										data-paint-scope={trPaint?.scope}
										style:--paint-light={trStyles?.light}
										style:--paint-dark={trStyles?.dark}
										data-fill={isActive && lyricTime >= line.t
											? "sung"
											: "unsung"}
										>{trSpan.lead}{trSpan.text}{trSpan.tail}</span
									>
								{/each}</span
							>
						{/if}
					</div>
				{/each}
			</div>
		</div>
	{/if}
</div>

<style>
	.lyrics-pane {
		position: relative;
		display: flex;
		height: 100%;
		min-width: 0;
		flex-direction: column;
		align-items: center;
		/* 未唱文字：与主题色同明度的中性灰（同不透明度，只靠色相区分），
		   使一行内只有颜色差异、行与行之间只剩距离衰减 */
		--unsung-base: var(--music-lyric-unsung);
		/* 逐字扫过的软边：同时按 em 与百分比取较小值，窄字形（间奏的 `•`、标点）
		   不会被软边完全覆盖，从而始终能够填满 */
		--fill-edge: min(0.35em, 20%);
	}

	/* 渐变文字靠 background-clip 上色，本身没有实色；选中时必须由
	   ::selection 补一个可读的颜色，否则选中时只剩高亮矩形、文字不可见。
	   （::selection 的 color 在 Chromium 里会盖过元素上的
	   -webkit-text-fill-color: transparent，因此不需要修改渐变规则） */
	.lyrics-pane :global(::selection) {
		color: var(--music-ink);
	}

	.scroller {
		position: relative;
		display: flex;
		flex: 1;
		min-height: 0;
		/* 歌词列宽度小于整个右栏，以缩短每行长度、便于阅读 */
		width: 100%;
		max-width: 42rem;
		flex-direction: column;
		padding-inline: 1rem;
		/* 不接收用户滚动：仍可程序化调用 scrollTo，滚轮与手势事件向外传递 */
		overflow: hidden;
		/* 位置完全由脚本决定，禁用浏览器的滚动锚定自动调整 */
		overflow-anchor: none;
		/* 上下两端渐隐，滚动到边界时不出现硬边 */
		-webkit-mask-image: linear-gradient(
			to bottom,
			transparent 0,
			#000 7%,
			#000 93%,
			transparent 100%
		);
		mask-image: linear-gradient(
			to bottom,
			transparent 0,
			#000 7%,
			#000 93%,
			transparent 100%
		);
	}

	.list {
		display: flex;
		flex-direction: column;
		gap: 0.1rem;
		padding-block: var(--lyric-gutter, 0px);
	}

	/* 带翻译时加大句与句之间的距离：同一句的译文贴近原文（`.line` 内部间距更小），
	   前后两句之间留出可见分隔，使每组「原文 + 译文」在视觉上自成一个单元 */
	.list[data-translation="true"] {
		gap: 0.4rem;
	}

	.line {
		display: flex;
		width: 100%;
		flex-direction: column;
		gap: 0.2rem;
		/* 铺满整行宽度，对齐方式才生效 */
		align-items: stretch;
		padding: 0.4rem 0.6rem;
		/* 译文使用中档字重；原文在 `.text` 里单独挂歌词字体 */
		font-weight: 500;
		/* 行内文字统一用这个字号，译文按 em 相对它缩放 */
		font-size: 1.5rem;
		/* 非当前行的文字统一使用未唱灰：过去行与未来行同色，
		   行与行之间只由距离 opacity 区分；未唱灰也与当前行的未唱部分一致 */
		color: var(--music-lyric-unsung);
		text-align: var(--lyric-align, center);
		/* 行按与当前行的距离衰减；步长由 `.music-host` 按亮/暗模式给出
		   （深色底上同样的透明度更显亮，因此深色模式使用更陡的步长）。
		   保留一个下限：否则深色模式最远的行会完全透明，拖动进度条跳转时
		   途经的行会直接消失，而不是留下一行淡淡可见的文字 */
		opacity: max(
			0.15,
			calc(1 - var(--distance) * var(--music-lyric-distance-step, 0.15))
		);
		/* 未唱状态的文字颜色，行内按需覆盖 */
		--unsung-color: var(--unsung-base);
		/* 当前行用 transform 轻微缩放：它不参与布局，不会触发整列重排，
		   代价仅为该行的合成与重绘，优于逐帧重排的 font-size 动画。
		   origin 跟随对齐方式（见 lineOrigin），左对齐与右对齐时文字边缘不位移 */
		transform-origin: var(--line-origin, center);
		/* 各行字号与行距一致，切行时整列高度不变，只有颜色、位置与轻微缩放在变化。
		   缩放时长读取 `--line-grow-ms`（即本次滚动补间的时长），缓动与滚动一致，
		   两者同时开始、同时结束。该变量必须写在行元素自身上（与 `data-active` 同一次
		   属性写入），写在祖先上时浏览器会先用旧时长启动过渡 */
		transition:
			opacity 260ms ease,
			color 260ms ease,
			transform var(--line-grow-ms, 600ms) cubic-bezier(0.65, 0, 0.35, 1);
	}

	.line[data-active="true"] {
		opacity: 1;
		/* 已唱部分直接使用行色（主题色或 `{c:}`），不做明度压深：
		   压深会使浅色模式显得沉闷，也会与主题色脱节 */
		color: var(--line-color);
		/* 当前行轻微缩放，歌词与译文一同变化 */
		transform: scale(1.08);
	}

	/* 颜色只属于当前行：非当前行不保留任何自定义色，统一用未唱灰。
	   （此处曾给带颜色的行混入行色，彩色歌词出现后与灰行相邻时反差过大，故移除） */

	.text {
		display: block;
		/* 原文使用歌词字体（未配置时回退到 body），字重与译文一致 */
		font-family: var(--font-lyric, inherit);
		font-weight: 500;
		line-height: 1.6;
		text-wrap: pretty;
	}

	/* 一段 = 前置装饰 + 正片 + 后置装饰；颜色设置在整段上，子元素只负责亮暗与渐变 */
	.span {
		color: var(--span-color);
	}

	/* 歌曲配色关闭。
	   涂装本身保留（不移除 `data-paint`），只把亮 / 暗两套渐变覆盖为主题色的纯色：
	   这样当前行的文字不会经历「先失去渐变、退回旧段色、再过渡到主题色」的中间态，
	   切换在一次样式重算内完成。渐变属性内联在行 / 段 / 译文段上，因此用
	   `!important` 覆盖内联值；该覆盖同时作用于 `.line` / `.span`（继承给没有自己
	   变量的子元素）和带 `data-paint` 的元素（自己写了内联变量的情况）。

	   `html[data-music-colors="off"]` 那组是同一规则的「首帧」版本：Layout 的主题脚本在
	   hydration 之前就写下该标记，此时属性还在、Svelte 还没接管，内联渐变必须先被压掉。 */
	.lyrics-pane[data-plain-colors] .line,
	.lyrics-pane[data-plain-colors] .span,
	.lyrics-pane[data-plain-colors] [data-paint="true"],
	:global(html[data-music-colors="off"]) .line,
	:global(html[data-music-colors="off"]) .span,
	:global(html[data-music-colors="off"]) [data-paint="true"] {
		--paint-light: linear-gradient(
			var(--music-accent-strong),
			var(--music-accent-strong)
		) !important;
		--paint-dark: linear-gradient(
			var(--music-accent-strong),
			var(--music-accent-strong)
		) !important;
	}

	/* 行色也是内联变量：配色关闭时覆盖它，未写涂装的文字与译文才会跟着主题色 */
	:global(html[data-music-colors="off"]) .line {
		--line-color: var(--music-accent-strong) !important;
	}

	/* 未写涂装、只有颜色（例如解析失败的原始颜色字符串）的段：当前行也改为主题色。
	   过去 / 未来行仍然继承行上的未唱灰。 */
	.lyrics-pane[data-plain-colors] .line[data-active="true"] .span,
	:global(html[data-music-colors="off"]) .line[data-active="true"] .span {
		color: var(--music-accent-strong);
	}

	.fill,
	.deco {
		transition: color 180ms ease;
	}

	/* 尚未唱到的正片、尚未唱到的装饰（空格、标点）使用中性灰 */
	.fill[data-fill="unsung"],
	.deco[data-fill="unsung"] {
		color: var(--unsung-color);
	}

	/* 正在填充：以渐变作为文字颜色，边缘保留软过渡以避免颜色突变。
	   百分比基于元素自身宽度；装饰与正片共享同一段扫过进度，进度按实测字宽
	   分配（见 `spanMetrics`），因此标点与正片以同一速度扫过，
	   渐变末端使用未唱的中性灰，形成由灰到行色的过渡。
	   `--fill-edge` 同时按 em 与百分比取较小值：`•` 这类窄字形会整块落在软边内，
	   仅按 em 计算时填充始终无法完成，切换到已唱色的瞬间会出现明显跳变。 */
	.fill[data-fill="filling"],
	.deco[data-fill="filling"] {
		transition: none;
		-webkit-background-clip: text;
		background-clip: text;
		-webkit-text-fill-color: transparent;
		background-image: linear-gradient(
			to right,
			currentColor calc(var(--span-fill) - var(--fill-edge)),
			var(--unsung-color) calc(var(--span-fill) + var(--fill-edge))
		);
	}

	/* 渐变涂装：当前行把渐变铺在文字上；未唱 / 非当前由下面的规则移除背景，
	   只保留不透明的灰字（渐变留在灰字下面会从抗锯齿边缘透出颜色）。
	   离开当前行的那一小段时间由 `[data-leaving]` 动画补回渐变，做交叉淡出。
	   亮 / 暗两套颜色由行或段上的 `--paint-light` / `--paint-dark` 提供：
	   不能写成 `--paint: var(--paint-light)` 再靠继承，自定义属性在声明处
	   就会解析，父级没有 `--paint-light` 时会直接失效 */
	.fill[data-paint="true"],
	.deco[data-paint="true"] {
		-webkit-background-clip: text;
		background-clip: text;
		background-image: var(--paint-light);
		background-size: 100% 100%;
		background-position: 0 0;
		background-repeat: no-repeat;
		color: transparent;
	}

	/* 整行横向渐变：行宽与段偏移由 measureAllPaint 写进 `--paint-w` / `--paint-x`，
	   让同一行的每一段都采样同一条渐变；其余涂装铺满本段即可 */
	.fill[data-paint="true"][data-paint-axis="x"][data-paint-scope="line"],
	.deco[data-paint="true"][data-paint-axis="x"][data-paint-scope="line"] {
		background-size: var(--paint-w, 100%) 100%;
		background-position: calc(-1 * var(--paint-x, 0px)) 0;
	}

	:global(.dark) .fill[data-paint="true"],
	:global(.dark) .deco[data-paint="true"] {
		background-image: var(--paint-dark);
	}

	/* 未唱 / 非当前：不透明灰覆盖（此时**不绘制**渐变，否则灰字边缘会透出一圈颜色）；
	   离开当前行后的 `LEAVE_FADE_MS` 内由下面的 `[data-leaving]` 动画补一段渐变淡出，
	   动画结束时移除渐变，只剩纯灰，与普通歌词的淡出观感一致 */
	.fill[data-paint="true"][data-fill="unsung"],
	.deco[data-paint="true"][data-fill="unsung"] {
		color: var(--unsung-color);
		background-image: none;
	}

	/* 刚离开当前行：动画期间保留渐变（灰字同时淡入），结束帧移除背景 */
	.line[data-leaving="true"] .fill[data-paint="true"][data-fill="unsung"],
	.line[data-leaving="true"] .deco[data-paint="true"][data-fill="unsung"] {
		animation: lyric-paint-fadeout 180ms linear;
	}

	:global(.dark) .line[data-leaving="true"] .fill[data-paint="true"][data-fill="unsung"],
	:global(.dark) .line[data-leaving="true"] .deco[data-paint="true"][data-fill="unsung"] {
		animation: lyric-paint-fadeout-dark 180ms linear;
	}

	@keyframes lyric-paint-fadeout {
		from,
		99% {
			background-image: var(--paint-light);
		}
		to {
			background-image: none;
		}
	}

	@keyframes lyric-paint-fadeout-dark {
		from,
		99% {
			background-image: var(--paint-dark);
		}
		to {
			background-image: none;
		}
	}

	/* 逐字扫过：在渐变之上再覆盖一层灰，进度只作用于这一层。进入本态时 color 从灰
	   直接切到透明，但填充进度接近零时这一层灰覆盖整段，因此不出现突兀的跳变 */
	.fill[data-paint="true"][data-fill="filling"],
	.deco[data-paint="true"][data-fill="filling"] {
		transition: none;
		color: transparent;
		background-image:
			linear-gradient(
				to right,
				transparent 0 calc(var(--span-fill) - var(--fill-edge)),
				var(--unsung-color) calc(var(--span-fill) + var(--fill-edge))
			),
			var(--paint-light);
		background-size:
			100% 100%,
			100% 100%;
		background-position:
			0 0,
			0 0;
	}

	/* 只对「整行 + 横向」的填充态换用测量值；段内 / 纵向涂装不受行宽影响 */
	.fill[data-paint="true"][data-fill="filling"][data-paint-axis="x"][data-paint-scope="line"],
	.deco[data-paint="true"][data-fill="filling"][data-paint-axis="x"][data-paint-scope="line"] {
		background-size:
			100% 100%,
			var(--paint-w, 100%) 100%;
		background-position:
			0 0,
			calc(-1 * var(--paint-x, 0px)) 0;
	}

	:global(.dark) .fill[data-paint="true"][data-fill="filling"],
	:global(.dark) .deco[data-paint="true"][data-fill="filling"] {
		background-image:
			linear-gradient(
				to right,
				transparent 0 calc(var(--span-fill) - var(--fill-edge)),
				var(--unsung-color) calc(var(--span-fill) + var(--fill-edge))
			),
			var(--paint-dark);
	}

	/* 译文：与原文同处一个句块；没有翻译的行不占位。
	   字体使用译文字体（马路口圆体的简体中文字形版本），与原文分属两个地区变体；
	   未配置译文字体时回退到歌词字体。颜色始终继承本行，与原文使用同一透明度，
	   层级只由字号区分；颜色过渡与原文的段一致，行开始 / 结束时两侧一起渐变 */
	.tr-text {
		display: block;
		font-family: var(--font-lyric-tr, var(--font-lyric, inherit));
		font-size: 0.8em;
		line-height: 1.45;
		color: inherit;
		transition: color 180ms ease;
	}

	/* 行开始前，译文与原文一样使用未唱灰 */
	.tr-text[data-sung="false"] {
		color: var(--unsung-color);
	}

	/* 右上角小工具条：右边缘与歌词列的内侧对齐（按列宽的一半偏移），
	   而不是相对整个右栏定位 */
	.toolbar {
		position: absolute;
		z-index: 2;
		top: 0.7rem;
		right: max(0.75rem, calc(50% - 21rem));
		display: flex;
		align-items: center;
		gap: 0.15rem;
		padding: 0.15rem;
		border-radius: 999px;
		background-color: color-mix(in oklab, var(--card-bg) 66%, transparent);
		-webkit-backdrop-filter: blur(8px);
		backdrop-filter: blur(8px);
		box-shadow: 0 1px 2px rgb(0 0 0 / 0.06);
	}

	/* 默认半透明，避免干扰歌词显示；悬停或聚焦时完全显现。
	   静止透明度对所有设备生效：若只写在 hover 媒体查询里，触屏会一直保持完全显现 */
	.toolbar {
		opacity: 0.62;
		transition: opacity 160ms ease;
	}

	@media (hover: hover) {
		.toolbar:hover,
		.toolbar:focus-within {
			opacity: 1;
		}
	}

	.group {
		display: flex;
		align-items: center;
		gap: 0.1rem;
	}

	.tool {
		display: grid;
		place-items: center;
		width: 1.5rem;
		height: 1.5rem;
		padding: 0;
		border: 0;
		border-radius: 999px;
		background: transparent;
		color: var(--content-meta);
		cursor: pointer;
		transition:
			color 150ms ease,
			background-color 150ms ease;
	}

	.tool svg {
		width: 0.85rem;
		height: 0.85rem;
		fill: none;
		stroke: currentColor;
		stroke-width: 1.6;
		stroke-linecap: round;
	}

	.tool:hover {
		color: var(--music-accent-strong);
	}

	.tool[aria-pressed="true"] {
		background-color: color-mix(in oklab, var(--music-accent) 20%, transparent);
		color: var(--music-accent-strong);
	}

	/* 单字按钮（逐 / 译） */
	.tool.glyph {
		font-size: 0.68rem;
		font-weight: 600;
	}

	.sep {
		width: 1px;
		height: 0.9rem;
		background: color-mix(in oklab, var(--music-ink) 14%, transparent);
	}
</style>
