<script lang="ts">
import Icon from "@components/common/Icon.svelte";
import { onMount, untrack } from "svelte";
import {
	type MusicVisualizerConfig,
	musicVisualizerConfig,
} from "@/config/musicVisualizerConfig";
import type { MusicTrack } from "@/types/music";
import type { LyricLine } from "@/utils/lrc";
import { autoMix } from "@/utils/lyric-paint";
import { readStored, writeStored } from "@/utils/storage-utils";
import BeatRing from "./BeatRing.svelte";
import CoverPane from "./CoverPane.svelte";
import LyricsView from "./LyricsView.svelte";
import { player } from "./player.svelte";
import StageGlow from "./StageGlow.svelte";
import TimingDebug from "./TimingDebug.svelte";
import TransportBar from "./TransportBar.svelte";

/**
 * 单曲页的播放器舞台
 *
 * 布局：桌面左栏为封面与控制条（控制条位于封面下方），右栏为整高歌词；移动端为封面与
 * 歌词两屏横向滑动（使用原生 scroll-snap，不依赖手势代码），控制条固定在卡片底部。
 *
 * 这些部件放在同一个 island 内，以便共用同一个播放器实例：页面只登记「本页展示的是
 * 哪一首」（`setStageTrack`），实际队列在按下播放时才替换。
 *
 * `--music-accent` 在此统一声明，子组件直接引用；卡片外观由 `card-base` 提供。
 */
type MusicAccent = string | { light?: string; dark?: string };

let {
	track,
	lyrics,
	quote = "",
	accent = "",
	spectrum,
	kiai = [],
	effects = [],
}: {
	/** 本页展示的曲目（单曲页只有一首，并非播放器队列） */
	track: MusicTrack;
	lyrics: LyricLine[];
	/** 一句话描述，显示在封面下方；同时会用于页面顶部横幅 */
	quote?: string;
	/** frontmatter 中的主题色：字符串（两套均由它推导）或 { light, dark }；空串表示使用全站主题色 */
	accent?: MusicAccent;
	/** frontmatter 中的频谱覆写（仅填写需要覆盖的字段，其余沿用全局默认） */
	spectrum?: Partial<MusicVisualizerConfig>;
	/** kiai 区间（秒）：该区间内光晕每拍闪动一次且左右交替（非 kiai 区间按 `NORMAL_BEATS` 的间隔两侧同步闪动） */
	kiai?: number[][];
	/** 特效区间（秒）：仅在这些区间内闪动，按触发的那一拍判定，空数组表示全曲 */
	effects?: number[][];
} = $props();

/**
 * 歌曲配色开关（默认为开）。
 *
 * 关闭后整张舞台只保留站点主题色：歌词中的 `{c:…}` 不再生效，`theme.accent` 也
 * 不再参与（节拍环 / 进度条 / 焦点环 / 舞台卡色相 / 频谱均回退到 `--primary`）。
 * 开关状态保存于本地，刷新与切页后保持；默认值为开，仅当本地记录为关闭状态时才关闭。
 */
const COLORS_KEY = "music-stage-colors";

/**
 * 配色关闭时 `<html>` 上的标记（`data-music-colors="off"`）。
 *
 * Layout 的主题脚本在解析阶段按本地记录写入该标记，样式据此在 hydration 之前就把
 * 舞台与歌词回退到主题色；Svelte 接管后由 `setColorsFlag()` 维护，两者保持同一语义。
 */
function setColorsFlag(on: boolean): void {
	if (typeof document === "undefined") return;
	if (on) document.documentElement.removeAttribute("data-music-colors");
	else document.documentElement.setAttribute("data-music-colors", "off");
}

/**
 * 首帧状态取自上面那个标记：此时 Svelte 尚未接管，读不到本地存储的初始值，
 * 而标记已经写在 `<html>` 上，因此 hydration 的第一次渲染就与首帧一致，
 * 不会先按默认的「开」渲染一帧再回退到主题色。
 */
function initialColorOn(): boolean {
	if (typeof document === "undefined") return true;
	return document.documentElement.getAttribute("data-music-colors") !== "off";
}

let colorOn = $state(initialColorOn());

function toggleColors(): void {
	colorOn = !colorOn;
	writeStored(COLORS_KEY, colorOn ? "1" : "0");
	setColorsFlag(colorOn);
}

// 播放器是全局的：此处只登记「本页展示的是哪一首」，实际队列在按下播放时才替换。
// 离开页面时清除登记，否则其他页面的歌词仍会跟随它更新。
//
// 必须使用 untrack：setStageTrack 内部会读写播放器状态（连接管理器、必要时接管队列），
// 直接放在 effect 内会使同一份状态既被读取又被写入 → 无限重跑
// （表现为整个 island 抛出 effect_update_depth_exceeded 后失去响应）。
$effect(() => {
	const current = track;
	untrack(() => player.setStageTrack(current));

	return () => player.setStageTrack(null);
});
/** 频谱的最终配置：全局默认与这首歌的覆写合并；关闭歌曲配色时颜色同样回退到主题色 */
const visualizer = $derived<MusicVisualizerConfig>({
	...musicVisualizerConfig,
	...spectrum,
	// 空串表示跟随 `--music-accent`，即等同于站点主题色
	color: colorOn ? (spectrum?.color ?? musicVisualizerConfig.color) : "",
});

/**
 * 单曲主题色的亮 / 暗两份。
 *
 * frontmatter 可以只写一个字符串（两套都由它推导），也可以写 `{ light, dark }`；
 * 只写了其中一套时，另一套由它推导。推导规则与歌词颜色一致：亮色向深墨色混合、
 * 暗色向白色混合，混合比例与歌词配色相同。两者都不存在时返回 null，由 CSS 回退到站点主题色。
 */
const accentPair = $derived.by(() => {
	const base = typeof accent === "string" ? accent : "";
	const light = typeof accent === "string" ? "" : (accent.light ?? "");
	const dark = typeof accent === "string" ? "" : (accent.dark ?? "");
	const source = light || base || dark;
	if (!source) return null;

	return {
		light: light || autoMix(source, "light"),
		dark: dark || autoMix(source, "dark"),
	};
});

/**
 * 光晕闪动开关默认关闭：该效果的视觉干扰较强，应由需要观看特效的用户主动开启。
 * 开关状态保存于本地，刷新与切页后保持。
 */
const GLOW_KEY = "music-stage-glow";
let glowOn = $state(false);

onMount(() => {
	glowOn = readStored(GLOW_KEY) === "1";
	colorOn = readStored(COLORS_KEY) !== "0";
	// 本地记录是唯一真源：标记与它不一致时（例如主题脚本没跑）在这里对齐
	setColorsFlag(colorOn);
});

function toggleGlow(): void {
	glowOn = !glowOn;
	writeStored(GLOW_KEY, glowOn ? "1" : "0");
}

/** 移动端当前停留的屏：首屏为封面，次屏为歌词 */
let paneIndex = $state(0);
let carousel: HTMLDivElement | undefined = $state();

function syncPane(): void {
	if (!carousel || carousel.clientWidth === 0) return;

	const next = Math.round(carousel.scrollLeft / carousel.clientWidth);
	if (next !== paneIndex) paneIndex = next;
}

function goPane(index: number): void {
	if (!carousel) return;
	carousel.scrollTo({
		left: index * carousel.clientWidth,
		behavior: "smooth",
	});
}

// 横竖屏切换时（桌面布局为 display:contents，没有滚动位置）滚动位置会被重置，
// 仅依赖 scroll 事件可能不会触发，因此尺寸变化后再同步一次指示点
$effect(() => {
	const element = carousel;
	if (!element) return;

	const observer = new ResizeObserver(syncPane);
	observer.observe(element);

	return () => observer.disconnect();
});

const panes = [
	{ index: 0, label: "封面" },
	{ index: 1, label: "歌词" },
];
</script>

<div
	class="music-host"
	style:--music-accent-light={colorOn ? accentPair?.light : undefined}
	style:--music-accent-dark={colorOn ? accentPair?.dark : undefined}
	style:--music-accent-strong-light={colorOn ? accentPair?.light : undefined}
	style:--music-accent-strong-dark={colorOn ? accentPair?.dark : undefined}
>
	<div
		class="card-base music-stage"
		data-accent={colorOn && accentPair ? "true" : undefined}
	>
		<!-- 节拍光晕：铺在卡片左右内边缘，位于内容之下；默认关闭 -->
		{#if glowOn}
			<StageGlow {kiai} {effects} />
		{/if}

		<!--
			左上角这一组是「可视化」区：节拍环（指示器）与各项效果开关。
			它位于卡片级 overlay（而非封面屏内部），因此移动端滑到歌词屏时仍然可见；
			后续新增可视化 toggle 时在此追加按钮即可。
		-->
		<div class="stage-tools">
			<BeatRing {effects} />

			<button
				type="button"
				class="stage-toggle"
				aria-pressed={glowOn}
				aria-label="光晕闪动"
				title={glowOn ? "关闭光晕闪动" : "开启光晕闪动"}
				onclick={toggleGlow}
			>
				<svg viewBox="0 0 16 16" aria-hidden="true">
					<path
						d="M8 1c.6 4.2 2.8 6.4 7 7-4.2.6-6.4 2.8-7 7-.6-4.2-2.8-6.4-7-7 4.2-.6 6.4-2.8 7-7z"
					/>
				</svg>
			</button>

			<!-- 歌曲配色：关闭后歌词中的 `{c:}` 与 `theme.accent` 全部回退到站点主题色 -->
			<button
				type="button"
				class="stage-toggle"
				aria-pressed={colorOn}
				aria-label="歌曲配色"
				title={colorOn ? "关闭歌曲配色" : "使用歌曲配色"}
				onclick={toggleColors}
			>
				<Icon icon="material-symbols:palette" />
			</button>
		</div>

		<div class="stage-grid">
			<div
				class="carousel"
				bind:this={carousel}
				onscroll={syncPane}
				aria-label="播放器视图"
				role="group"
			>
				<div class="pane">
					<CoverPane track={track} {quote} spectrum={visualizer} />
				</div>
				<div class="pane">
					<LyricsView lines={lyrics} plainColors={!colorOn} />
				</div>
			</div>

			<div class="transport-wrap">
				<div class="dots">
					{#each panes as pane (pane.index)}
						<button
							type="button"
							class="dot"
							data-active={paneIndex === pane.index}
							aria-label={`显示${pane.label}`}
							aria-current={paneIndex === pane.index ? "true" : undefined}
							onclick={() => goPane(pane.index)}
						></button>
					{/each}
				</div>

				<TransportBar crossOrigin={visualizer.enable} />
			</div>
		</div>
	</div>

	<TimingDebug {effects} />
</div>

<style>
	/* 卡片外观由 card-base 提供（与全站一致），此处只声明播放器自己的色板。
	   `--deep-text` 在深色模式下没有重定义（始终为深墨色），因此不可使用。
	   色板声明在这一层，舞台与时间校准面板均为其子节点，两边都能取到。 */
	.music-host {
		display: flex;
		flex-direction: column;
		gap: 1rem;
		--music-ink: rgb(0 0 0 / 0.9);
		/* 未唱文字与非当前行文字：与主题色同明度的中性灰（不透明度相同，仅以色相区分） */
		--music-lyric-unsung: oklch(0.60 0 0);
		/* 歌词行按距离衰减的步长：浅色底上降低透明度带来的观感变化更明显，
		   深色底上相同透明度仍显得较亮，因此两种模式采用不同步长 */
		--music-lyric-distance-step: 0.15;
		/* 单曲主题色按模式取值；未配置 theme.accent 时回退到站点主题色 */
		--music-accent: var(--music-accent-light, var(--primary));
		--music-accent-ink: #fff;
		/* 歌词当前行使用该变量：单曲配置了 accent 时与 accent 同值（已按模式校正），
		   否则沿用「站点主题色在浅色底上适当加深」的既有规则。
		   两个回退值单独命名，配色关闭的兜底规则需要复用（见下方）。 */
		--music-accent-strong-fallback-light: color-mix(
			in oklab,
			var(--primary) 92%,
			#111
		);
		--music-accent-strong-fallback-dark: color-mix(
			in oklab,
			var(--primary) 88%,
			#fff
		);
		--music-accent-strong: var(
			--music-accent-strong-light,
			var(--music-accent-strong-fallback-light)
		);
	}

	:global(.dark) .music-host {
		--music-ink: rgb(255 255 255 / 0.94);
		--music-lyric-unsung: oklch(0.72 0 0);
		/* 深色底需要更陡的衰减，远处行才能明显弱化 */
		--music-lyric-distance-step: 0.2;
		--music-accent: var(--music-accent-dark, var(--primary));
		--music-accent-ink: rgb(0 0 0 / 0.75);
		--music-accent-strong: var(
			--music-accent-strong-dark,
			var(--music-accent-strong-fallback-dark)
		);
	}

	/* 配色关闭时（`<html data-music-colors="off">`）的兜底。
	   内联的 accent 变量与 `data-accent` 要等 Svelte 接管之后才会被移除，而 Layout 的
	   主题脚本在首帧之前就写好了这个标记，因此这里直接用 `!important` 覆盖内联变量
	   （important 声明优先于内联普通声明），取值与「没有 theme.accent」时完全相同。
	   标记由 `setColorsFlag()` 与本地记录保持同步。 */
	:global(html[data-music-colors="off"]) .music-host {
		--music-accent-light: var(--primary) !important;
		--music-accent-dark: var(--primary) !important;
		--music-accent-strong-light: var(
			--music-accent-strong-fallback-light
		) !important;
		--music-accent-strong-dark: var(
			--music-accent-strong-fallback-dark
		) !important;
	}

	/* 光晕与节拍环的定位祖先必须是这张卡片本身：未声明 position 时，
	   StageGlow 中的 absolute 元素会逐层向上找到页面容器，
	   竖直方向就会跨到下方的介绍卡片上。 */
	.music-stage {
		position: relative;
	}

	/* 键盘焦点环跟随单曲主题色（全站基线位于 main.css 的 @layer components 中
	   并使用 --primary；该规则在 layer 内，此处为无 layer 规则，可直接覆盖）。
	   未配置 theme.accent 时 --music-accent 本身即回退到 --primary，行为不变；
	   延迟校准卡片位于 .music-stage 之外，仍使用站点主题色。 */
	.music-stage
		:global(
			:where(
					button,
					input,
					select,
					textarea,
					[tabindex]:not([tabindex="-1"])
				):focus-visible
		) {
		outline-color: var(--music-accent);
	}

	/* 显式配置了 theme.accent 时，仅深色模式的舞台卡背景跟随歌曲色相。
	   浅色模式不染色：此前以相对颜色语法取 accent 的极高明度、极低彩度值，
	   视觉上呈现为一层发灰的染色；现在直接使用站点卡片色，followTheme 打开时
	   与其他卡片取值一致（纯白或站点色相的近白），关闭时为纯白。
	   深色模式只替换色相，明度与彩度沿用全站卡片底色，半透明壁纸模式下
	   以同一色相替换 --card-bg-transparent，透明度与全站一致。
	   配色关闭的标记同时排除该规则：首帧时 `data-accent` 还在，但卡片不应染色。
	   不支持相对颜色语法的浏览器保持默认背景（整块规则不生效，不会写入无效变量）。 */
	@supports (color: oklch(from red 1 0 0)) {
		:global(.dark:not([data-music-colors="off"])) .music-stage[data-accent] {
			--card-bg: oklch(from var(--music-accent) 0.23 0.015 h);
			--card-bg-transparent: oklch(
				from var(--music-accent) 0.23 0.015 h /
					var(--card-transparent-opacity, 0.6)
			);
		}
	}

	/* 左上角的可视化簇。横排与竖排的取舍依据：
	   移动端采用横排 —— 整张卡片只有一屏封面，横排既不占高度也不会与歌词重叠；
	   桌面端采用竖排 —— 横排会恰好压在封面图的上边界高度，竖排沿封面左侧的空白向下排列，
	   同时填补该处空白。后续新增的 toggle 沿主轴追加即可。 */
	.stage-tools {
		position: absolute;
		z-index: 2;
		top: 0.7rem;
		left: 0.9rem;
		display: flex;
		flex-direction: row;
		align-items: center;
		gap: 0.5rem;
	}

	.stage-toggle {
		display: grid;
		place-items: center;
		width: 1.5rem;
		height: 1.5rem;
		padding: 0;
		border: 0;
		border-radius: 999px;
		background-color: color-mix(in oklab, var(--card-bg) 66%, transparent);
		-webkit-backdrop-filter: blur(8px);
		backdrop-filter: blur(8px);
		color: var(--content-meta);
		cursor: pointer;
		/* 离线图标集中的图标尺寸以 em 为单位，随按钮字号变化；内联的星光 svg
		   由下方的 `svg` 规则单独指定尺寸，两者最终大小一致 */
		font-size: 0.95rem;
		/* 静止状态即降低不透明度：各设备表现一致，触屏不会出现「始终处于 hover 态」的情况 */
		opacity: 0.62;
		transition:
			color 150ms ease,
			background-color 150ms ease,
			opacity 160ms ease;
	}

	.stage-toggle svg {
		width: 0.95rem;
		height: 0.95rem;
		fill: currentColor;
	}

	.stage-toggle[aria-pressed="true"] {
		background-color: color-mix(in oklab, var(--music-accent) 22%, transparent);
		color: var(--music-accent-strong);
	}

	@media (hover: hover) {
		.stage-toggle:hover,
		.stage-toggle:focus-visible {
			opacity: 1;
		}
	}

	.stage-grid {
		/* 光晕为绝对定位，内容需置于其上层 */
		position: relative;
		z-index: 1;
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		grid-template-rows: minmax(0, 1fr) auto;
		/* 下限保证矮屏（笔记本）下封面、标题与元数据仍可容纳，不会因溢出被裁切 */
		height: clamp(540px, 74dvh, 690px);
	}

	/* 移动端：横向 scroll-snap 作为切换器，垂直手势仍交由页面处理 */
	.carousel {
		display: flex;
		min-width: 0;
		overflow-x: auto;
		overflow-y: hidden;
		scroll-snap-type: x mandatory;
		overscroll-behavior-x: contain;
		scrollbar-width: none;
	}

	.carousel::-webkit-scrollbar {
		display: none;
	}

	.pane {
		flex: 0 0 100%;
		min-width: 0;
		height: 100%;
		scroll-snap-align: start;
	}

	.transport-wrap {
		display: flex;
		flex-direction: column;
		gap: 0.45rem;
		padding: 0.2rem 1.15rem 0.95rem;
	}

	.dots {
		display: flex;
		justify-content: center;
		gap: 0.1rem;
	}

	.dot {
		width: 18px;
		height: 18px;
		padding: 6px;
		border: 0;
		border-radius: 999px;
		background-color: color-mix(in oklab, var(--music-ink) 26%, transparent);
		background-clip: content-box;
		cursor: pointer;
		transition:
			width 200ms ease,
			background-color 200ms ease;
	}

	.dot[data-active="true"] {
		width: 30px;
		background-color: var(--music-accent);
	}

	@media (min-width: 768px) {
		/* 桌面：可视化簇改为竖排（封面栏出现，左侧存在竖向空白） */
		.stage-tools {
			flex-direction: column;
		}

		.stage-grid {
			/* 中等宽度下优先给较窄的封面栏，否则歌词列会被压缩得过窄 */
			grid-template-columns: minmax(0, 340px) minmax(0, 1fr);
			/* 下限随控制条高度增加而提高，保证封面栏可以容纳 */
			height: clamp(610px, 82vh, 740px);
		}

		/* 桌面端不使用轮播：两个 pane 直接作为 grid 项 */
		.carousel {
			display: contents;
		}

		.pane:nth-child(1) {
			grid-column: 1;
			grid-row: 1;
		}

		.pane:nth-child(2) {
			grid-column: 2;
			grid-row: 1 / span 2;
		}

		.transport-wrap {
			grid-column: 1;
			grid-row: 2;
			padding: 0.15rem 1.2rem 1.2rem;
		}

		.dots {
			display: none;
		}
	}

	/* 更宽的桌面：封面栏与歌词列一同加宽 */
	@media (min-width: 1050px) {
		.stage-grid {
			grid-template-columns: minmax(0, 430px) minmax(0, 1fr);
		}
	}
</style>
