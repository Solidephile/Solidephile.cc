<script lang="ts">
import Icon from "@components/common/Icon.svelte";
import { onMount } from "svelte";
import { formatDuration } from "@/utils/time-utils";
import { prepareAnalyser } from "./audio-context";
import { type PlayMode, player } from "./player.svelte";

/**
 * 播放控制条（进度、时间、上一首 / 播放 / 下一首）
 *
 * 本组件不持有 `<audio>`：音频由导航栏的全局播放器持有，切页不中断。此处只读取页面态
 * （`stageTime` / `stageDuration`），操作也委托给全局播放器。
 *
 * 拖动进度条时仅更新显示，松手后才执行 seek：交互更接近桌面播放器，同时避免按住期间
 * 每帧都发出一次 Range 请求。拖动结束的监听挂在 window 的 pointerup / pointercancel 上，
 * 指针移出元素后松手、或触屏手势被浏览器接管时都能正确收尾。
 */
let { crossOrigin = false }: { crossOrigin?: boolean } = $props();

/**
 * 播放模式的图标与文案。
 * 图标取自离线图标集（material-symbols 的 repeat / repeat-one / shuffle 已收录在
 * icons-data.json 中），与旧 widget 的 repeat 按钮使用同一套字形。
 */
const MODE_META: Record<PlayMode, { label: string; icon: string }> = {
	list: { label: "列表循环", icon: "material-symbols:repeat-rounded" },
	one: { label: "单曲循环", icon: "material-symbols:repeat-one-rounded" },
	random: { label: "随机播放", icon: "material-symbols:shuffle-rounded" },
};

let dragging = $state(false);
let dragValue = $state(0);

onMount(() => player.connect());

$effect(() => {
	if (!dragging) return;

	const finish = (): void => commitSeek();
	window.addEventListener("pointerup", finish, true);
	window.addEventListener("pointercancel", finish, true);

	return () => {
		window.removeEventListener("pointerup", finish, true);
		window.removeEventListener("pointercancel", finish, true);
	};
});

const duration = $derived(player.stageDuration);
const shownTime = $derived(dragging ? dragValue : player.stageTime);
/** 时长未知（云端曲目尚未加载出 metadata）时进度条不可用：否则区间会退化成 0~1 秒 */
const seekable = $derived(duration > 0);
const percent = $derived(
	duration > 0 ? Math.min(100, Math.max(0, (shownTime / duration) * 100)) : 0,
);
const single = $derived(player.stageTracks.length < 2);
const mode = $derived(player.playMode);
const modeMeta = $derived(MODE_META[mode]);

function beginDrag(event: Event & { currentTarget: HTMLInputElement }): void {
	dragging = true;
	dragValue = Number(event.currentTarget.value);
}

function handleInput(event: Event & { currentTarget: HTMLInputElement }): void {
	const value = Number(event.currentTarget.value);
	// 指针拖动期间仅预览；键盘方向键不在拖动中，直接生效
	if (dragging) {
		dragValue = value;
		return;
	}
	player.seek(value);
}

function commitSeek(value?: number): void {
	// change 事件携带输入框当前值，优先采用（指针在窗口外松开时更准确）
	if (typeof value === "number") dragValue = value;
	if (!dragging) return;
	dragging = false;
	player.seek(dragValue);
}

/**
 * 播放键：若目标不是当前曲目，先接管队列（本地曲目以整份本地歌单为队列，并从该曲开始），
 * 否则执行播放 / 暂停。
 *
 * 频谱开启时先把音频元素接入音频图谱、等待 context 实际运行后再开始播放：在路由切换期间
 * 或 context 未就绪时开播，媒体渲染器会重新连接一次，该次播放与时钟产生偏移（节拍器与
 * 格子偏早），需暂停后重新播放才恢复。
 */
async function togglePlayback(): Promise<void> {
	player.connect();

	const element = player.element;
	if (crossOrigin && element && !player.stagePlaying) {
		await prepareAnalyser(element);
	}

	player.toggleStage();
}
</script>

<div class="transport">
	<div class="seek-row">
		<span class="time">{formatDuration(shownTime)}</span>

		<input
			type="range"
			min="0"
			max={seekable ? duration : 1}
			step="0.1"
			value={shownTime}
			disabled={!seekable}
			aria-label="播放进度"
			aria-valuetext={`${formatDuration(shownTime)} / ${formatDuration(duration)}`}
			class="seek"
			data-dragging={dragging}
			style:--pct={`${percent}%`}
			onpointerdown={beginDrag}
			oninput={handleInput}
			onchange={(event) => commitSeek(Number(event.currentTarget.value))}
		/>

		<span class="time">{formatDuration(duration)}</span>
	</div>

	<div class="actions">
		<button
			type="button"
			class="mode"
			data-active={mode !== "list"}
			aria-label={`播放模式：${modeMeta.label}`}
			title={`播放模式：${modeMeta.label}`}
			onclick={() => player.cyclePlayMode()}
		>
			<Icon icon={modeMeta.icon} />
		</button>

		<button
			type="button"
			class="skip"
			disabled={single}
			aria-label="上一首"
			onclick={() => player.prev()}
		>
			<Icon icon="material-symbols:skip-previous-rounded" />
		</button>

		<button
			type="button"
			class="play"
			aria-label={player.stagePlaying ? "暂停" : "播放"}
			onclick={togglePlayback}
		>
			<Icon
				icon={player.stagePlaying
					? "material-symbols:pause-rounded"
					: "material-symbols:play-arrow-rounded"}
			/>
		</button>

		<button
			type="button"
			class="skip"
			disabled={single}
			aria-label="下一首"
			onclick={() => player.next()}
		>
			<Icon icon="material-symbols:skip-next-rounded" />
		</button>
	</div>
</div>

<style>
	.transport {
		display: flex;
		flex-direction: column;
		gap: 0.85rem;
		width: 100%;
	}

	.seek-row {
		display: flex;
		align-items: center;
		gap: 0.65rem;
	}

	.time {
		flex-shrink: 0;
		color: var(--content-meta);
		font-size: 0.72rem;
		font-variant-numeric: tabular-nums;
		font-weight: 500;
		letter-spacing: 0.02em;
	}

	/* 自绘进度条：细轨道与仅在悬停时出现的滑块 */
	.seek {
		-webkit-appearance: none;
		appearance: none;
		width: 100%;
		height: 18px;
		margin: 0;
		background: transparent;
		/* input 默认不继承文字色（UA 会赋值为 fieldtext），轨道由 currentColor 混合出的
		   颜色在深色模式下因此变为深灰，故此处显式指定 */
		color: var(--music-ink);
		cursor: pointer;
	}

	/* 时长未知时不可拖动：保留位置但降低不透明度，避免看起来仍可操作 */
	.seek:disabled {
		cursor: default;
		opacity: 0.45;
	}

	.seek::-webkit-slider-runnable-track {
		height: 4px;
		border-radius: 999px;
		background: linear-gradient(
			to right,
			var(--music-accent) var(--pct),
			color-mix(in oklab, currentColor 20%, transparent) var(--pct)
		);
	}

	.seek::-webkit-slider-thumb {
		-webkit-appearance: none;
		appearance: none;
		width: 13px;
		height: 13px;
		margin-top: -4.5px;
		border: 0;
		border-radius: 50%;
		background: var(--music-accent);
		box-shadow: 0 1px 3px rgb(0 0 0 / 0.25);
		transform: scale(0);
		transition: transform 150ms ease;
	}

	.seek:hover::-webkit-slider-thumb,
	.seek:focus-visible::-webkit-slider-thumb,
	.seek[data-dragging="true"]::-webkit-slider-thumb {
		transform: scale(1);
	}

	.seek::-moz-range-track {
		height: 4px;
		border-radius: 999px;
		background: color-mix(in oklab, currentColor 20%, transparent);
	}

	.seek::-moz-range-progress {
		height: 4px;
		border-radius: 999px;
		background: var(--music-accent);
	}

	.seek::-moz-range-thumb {
		width: 13px;
		height: 13px;
		border: 0;
		border-radius: 50%;
		background: var(--music-accent);
		box-shadow: 0 1px 3px rgb(0 0 0 / 0.25);
	}

	.seek:focus-visible {
		outline: 2px solid color-mix(in oklab, var(--music-accent) 60%, transparent);
		outline-offset: 3px;
		border-radius: 999px;
	}

	.actions {
		position: relative;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 1.15rem;
	}

	/* 播放模式固定在控制行左端（与旧 widget 的 repeat 位置相同）：该按钮为绝对定位，
	   因此上一首 / 播放 / 下一首 三者仍精确居中 */
	.mode {
		position: absolute;
		left: 0;
		top: 50%;
		transform: translateY(-50%);
		display: grid;
		place-items: center;
		width: 2.25rem;
		height: 2.25rem;
		padding: 0;
		border: 0;
		border-radius: 50%;
		background: transparent;
		/* 图标尺寸设置在按钮的 font-size 上：Icon 是子组件，其生成的 <svg> 无法获得
		   本组件的作用域类名，设置在图标上不会生效 */
		font-size: 1.4rem;
		/* 与旧 widget 的 repeat 使用同一个「次要图标色」：--content-meta（由主题定义的黑 / 白
		   不透明度）。此前使用 --music-ink 加透明度，深色模式下比 widget 更亮。 */
		color: var(--content-meta);
		cursor: pointer;
		transition:
			color 150ms ease,
			transform 150ms ease;
	}

	/* 非默认模式（单曲循环 / 随机）使用强调色，与旧 widget 的 repeat 一致 */
	.mode[data-active="true"] {
		color: var(--music-accent);
	}

	.mode:hover,
	.mode:focus-visible {
		color: var(--music-accent);
	}

	.mode:active {
		transform: translateY(-50%) scale(0.94);
	}

	.skip,
	.play {
		display: grid;
		place-items: center;
		padding: 0;
		border: 0;
		border-radius: 50%;
		background: transparent;
		cursor: pointer;
		transition:
			transform 150ms ease,
			background-color 150ms ease,
			color 150ms ease;
	}

	/* 上一首与下一首：图标与旧播放器一致（material-symbols rounded），
	   交互反馈也与旧播放器对齐：悬停只变色、按下缩放。
	   尺寸需设置在按钮的 font-size 上，设置在图标元素上不会生效：Icon 是子组件，其生成的
	   <svg> 无法命中本组件的作用域类名（`class="skip-icon"` 配 `.skip-icon{}` 不会生效，
	   图标会退回继承的字号，这也是此前图标偏小的原因）。svg 自身尺寸为 em。
	   material 的 play / skip 字形在 viewBox 中只占中间一小块，因此字号需接近按钮
	   尺寸，比例才与旧播放器一致。 */
	.skip {
		height: 2.5rem;
		width: 2.5rem;
		font-size: 1.75rem;
		color: var(--music-ink);
		opacity: 0.7;
	}

	.skip:hover:not(:disabled) {
		color: var(--music-accent);
		opacity: 1;
	}

	.skip:active:not(:disabled) {
		transform: scale(0.95);
	}

	.skip:disabled {
		cursor: default;
		opacity: 0.25;
	}

	/* 播放键：保留本站的设计（主题色实心圆与反色图标）。
	   字号同样需偏大，比例才与旧播放器的小圆按钮一致 */
	.play {
		height: 3.5rem;
		width: 3.5rem;
		font-size: 2.4rem;
		background-color: var(--music-accent);
		color: var(--music-accent-ink);
		box-shadow: 0 6px 18px -8px color-mix(in oklab, var(--music-accent) 80%, transparent);
	}

	.play:hover {
		transform: scale(1.06);
	}

	.play:active {
		transform: scale(0.95);
	}
</style>
