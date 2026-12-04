<script lang="ts">
import { beatState, inEffectWindow } from "@/utils/beat-utils";
import { player } from "./player.svelte";

/**
 * 卡片左右内边缘的节拍光晕
 *
 * - 非 kiai：两侧同时闪动，间隔为 `NORMAL_BEATS` 拍；
 * - kiai：两侧交替闪动，每拍一次（间隔更短、强度更高）；
 * - 由两侧横向渐变配合 `opacity` 驱动，仅写入合成层属性，不使用 filter，也不触发布局；
 * - 峰值固定在拍点上，衰减时长取固定值且不随触发周期拉伸：早期实现按周期归一化，
 *   光带在整个周期内持续亮起并缓慢起伏，感知到的闪动因此落在拍点之后，显得比鼓点更慢。
 */
let {
	kiai = [],
	effects = [],
	width = 28,
	gain = 0.5,
	kiaiGain = 0.7,
}: {
	kiai?: number[][];
	/** 特效区间（秒）：区间外不闪；空数组表示全曲都闪 */
	effects?: number[][];
	/** 光带宽度（舞台卡宽度的百分比） */
	width?: number;
	/** 普通段强度（0~1） */
	gain?: number;
	/** kiai 段强度（0~1，可以比 gain 大） */
	kiaiGain?: number;
} = $props();

/** 非 kiai 段的闪动间隔（拍，两侧同步）；kiai 段固定每拍一次 */
const NORMAL_BEATS = 2;
/** 单次闪动的衰减时长（秒）：与触发周期无关，衰减结束后即全暗 */
const FLASH_DECAY = 0.24;
/** 最终乘到 opacity 上的系数 */
const MAX_OPACITY = 0.5;
/** 光带宽度：舞台卡宽度的百分比，并限制上下限，避免窄屏过窄、宽屏过宽 */
const glowWidth = $derived(`clamp(28px, ${width}%, 190px)`);

function inKiai(time: number): boolean {
	for (const range of kiai) {
		const from = range[0];
		const to = range[1];
		if (typeof from !== "number" || typeof to !== "number") continue;
		if (time >= from && time <= to) return true;
	}

	return false;
}

const pulse = $derived.by(() => {
	const track = player.stageTrack;
	if (!track || !player.stagePlaying) return { left: 0, right: 0 };

	// 与节拍环共用同一套拍点计算；第一拍之前不闪动
	const time = player.stageTime;
	const beat = beatState(time, track.bpm, player.stageOffset);
	if (!beat || beat.beat < 0) return { left: 0, right: 0 };

	const kiaiNow = kiai.length > 0 && inKiai(time);

	// 距上一次触发已过去的拍数：kiai 每拍触发，非 kiai 每 NORMAL_BEATS 拍触发
	const beatsSince = kiaiNow
		? beat.phase
		: (beat.beat % NORMAL_BEATS) + beat.phase;

	// 是否闪动按触发那一拍的时刻判定（而非当前帧）：结尾那一拍的闪动
	// 会在区间结束后按自身衰减完成，不会被区间截断
	const triggerAt = time - beatsSince * beat.spb;
	if (!inEffectWindow(effects, triggerAt)) return { left: 0, right: 0 };

	// 峰值位于触发那一拍，之后按固定时长衰减到完全透明，
	// 剩余时间保持全暗，使感知到的闪动落在拍点上
	const envelope = Math.max(0, 1 - (beatsSince * beat.spb) / FLASH_DECAY);
	const value = envelope * (kiaiNow ? kiaiGain : gain) * MAX_OPACITY;

	if (kiaiNow) {
		// kiai：左右交替（首拍自左侧开始）
		return beat.beat % 2 === 0
			? { left: value, right: 0 }
			: { left: 0, right: value };
	}

	// 非 kiai：两侧同步闪动
	return { left: value, right: value };
});
</script>

<div
	class="glow"
	data-side="left"
	style:opacity={pulse.left}
	style:--glow-width={glowWidth}
></div>
<div
	class="glow"
	data-side="right"
	style:opacity={pulse.right}
	style:--glow-width={glowWidth}
></div>

<style>
	.glow {
		position: absolute;
		top: 0;
		bottom: 0;
		width: var(--glow-width, 12%);
		pointer-events: none;
		will-change: opacity;
	}

	/* 竖向光带：自边缘向内横向淡出，不使用圆形光斑 */
	.glow[data-side="left"] {
		left: 0;
		background: linear-gradient(
			to right,
			color-mix(in oklab, var(--music-accent) 80%, transparent) 0%,
			color-mix(in oklab, var(--music-accent) 26%, transparent) 45%,
			color-mix(in oklab, var(--music-accent) 0%, transparent) 100%
		);
	}

	.glow[data-side="right"] {
		right: 0;
		background: linear-gradient(
			to left,
			color-mix(in oklab, var(--music-accent) 80%, transparent) 0%,
			color-mix(in oklab, var(--music-accent) 26%, transparent) 45%,
			color-mix(in oklab, var(--music-accent) 0%, transparent) 100%
		);
	}
</style>
