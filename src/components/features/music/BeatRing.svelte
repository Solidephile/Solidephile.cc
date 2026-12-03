<script lang="ts">
import { beatState, beatTriggerTime, inEffectWindow } from "@/utils/beat-utils";
import { player } from "./player.svelte";

/**
 * 四等分节拍环：一拍亮一格，从右上起顺时针。
 *
 * 几何全部由 `size` / `stroke` / `gap` 算出来，改参数不用手工调弧线。
 *
 * 缝不是「把圆弧两端各缩一点角度」——那样两条边是两根半径，会在圆心相交，
 * 看着是楔形的。这里四段都按整个象限画满，再用一个旋转的矩形遮罩把缝切出来：
 * 矩形的两条长边平行，切出来的接缝边界才平行。`gap` 直接是缝宽（px）。
 *
 * 只在「换格」时才写 DOM，不做逐帧动画。
 */
let {
	size = 30,
	stroke = 6,
	gap = 2,
	effects = [],
}: {
	size?: number;
	/** 环线宽度 */
	stroke?: number;
	/** 段与段之间的缝宽（px） */
	gap?: number;
	/** 特效区间（秒）：区间外不亮格；空数组表示全曲都亮 */
	effects?: number[][];
} = $props();

const geometry = $derived.by(() => {
	const center = size / 2;
	const radius = Math.max(3, center - stroke / 2 - 1);
	// 遮罩槽在径向上要比环线长，保证整条缝都被切干净
	const reach = radius + stroke;

	const pointAt = (deg: number): [number, number] => {
		const rad = (deg * Math.PI) / 180;

		return [center + radius * Math.cos(rad), center + radius * Math.sin(rad)];
	};

	const arc = (from: number, to: number): string => {
		const [x0, y0] = pointAt(from);
		const [x1, y1] = pointAt(to);

		return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${radius.toFixed(2)} ${radius.toFixed(2)} 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
	};

	return {
		center,
		reach,
		// 从「右上」开始顺时针：每一格画满一个象限，缝交给遮罩
		arcs: [-1, 0, 1, 2].map((quadrant) =>
			arc(quadrant * 90, (quadrant + 1) * 90),
		),
		// 四个接缝的中心角度（右 / 下 / 左 / 上）
		seams: [0, 90, 180, 270],
	};
});

/** 当前亮第几格；没在播放、或当前拍的触发时刻不在特效区间内时 -1（全部熄灭） */
const active = $derived.by(() => {
	const track = player.stageTrack;
	if (!track || !player.stagePlaying) return -1;

	const time = player.stageTime;
	const beat = beatState(time, track.bpm, player.stageOffset);
	if (!beat) return -1;

	// 按这一拍的触发时刻判定：时间戳正好落在拍子上时，开始/结束那一拍都会亮
	if (!inEffectWindow(effects, beatTriggerTime(beat, time))) return -1;

	return ((beat.beat % 4) + 4) % 4;
});
</script>

<svg
	class="beat-ring"
	viewBox={`0 0 ${size} ${size}`}
	aria-hidden="true"
	style:--ring-size={`${size}px`}
	style:--ring-stroke={`${stroke}px`}
>
	<defs>
		<!-- 四条直边槽切出接缝：矩形长边平行，缝的两侧才是平行的 -->
		<mask
			id="beat-ring-seam-mask"
			maskUnits="userSpaceOnUse"
			x="0"
			y="0"
			width={size}
			height={size}
		>
			<rect x="0" y="0" width={size} height={size} fill="white" />
			{#each geometry.seams as angle (angle)}
				<rect
					x={geometry.center - gap / 2}
					y={geometry.center - geometry.reach}
					width={gap}
					height={geometry.reach * 2}
					fill="black"
					transform={`rotate(${angle - 90} ${geometry.center} ${geometry.center})`}
				/>
			{/each}
		</mask>
	</defs>

	<g mask="url(#beat-ring-seam-mask)">
		{#each geometry.arcs as path, index (index)}
			<path d={path} data-active={active === index} />
		{/each}
	</g>
</svg>

<style>
	.beat-ring {
		display: block;
		width: var(--ring-size);
		height: var(--ring-size);
	}

	.beat-ring path {
		fill: none;
		stroke: color-mix(in oklab, var(--music-ink) 20%, transparent);
		stroke-width: var(--ring-stroke);
		stroke-linecap: butt;
		/* 熄灭慢、点亮快 */
		transition: stroke 280ms ease-out;
	}

	.beat-ring path[data-active="true"] {
		stroke: var(--music-accent-strong);
		transition-duration: 70ms;
	}
</style>
