<script lang="ts">
import { beatState, beatTriggerTime, inEffectWindow } from "@/utils/beat-utils";
import { player } from "./player.svelte";

/**
 * 四等分节拍环：每拍点亮一格，自右上起顺时针推进。
 *
 * 几何完全由 `size` / `stroke` / `gap` 推导，调整参数不需要手工编辑弧线。
 *
 * 接缝不采用「将圆弧两端各收缩一段角度」的做法：该做法产生的两条边为半径方向，
 * 会在圆心相交，视觉上呈楔形。此处四段均按整个象限绘制，再用旋转矩形遮罩切出接缝：
 * 矩形两条长边平行，切出的接缝边界才平行。`gap` 即接缝宽度（px）。
 *
 * 仅在「换格」时写入 DOM，不进行逐帧动画。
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

/**
 * 接缝遮罩的 id。
 *
 * 同一页可能渲染多个节拍环，写死 id 会让后者的遮罩覆盖前者；`$props.id()` 在 SSR 与
 * hydration 中取同一个值，不会造成 id 不一致。
 */
const instanceId = $props.id();
const maskId = `beat-ring-seam-${instanceId}`;

const geometry = $derived.by(() => {
	const center = size / 2;
	const radius = Math.max(3, center - stroke / 2 - 1);
	// 遮罩槽在径向上需长于环线宽度，以保证整条接缝被完全切除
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
		// 自右上起顺时针：每一格画满一个象限，接缝由遮罩切出
		arcs: [-1, 0, 1, 2].map((quadrant) =>
			arc(quadrant * 90, (quadrant + 1) * 90),
		),
		// 四个接缝的中心角度（右、下、左、上）
		seams: [0, 90, 180, 270],
	};
});

/** 当前点亮的格序号；未播放、或该拍的触发时刻不在特效区间内时返回负值表示全部熄灭 */
const active = $derived.by(() => {
	const track = player.stageTrack;
	if (!track || !player.stagePlaying) return -1;

	const time = player.stageTime;
	const beat = beatState(time, track.bpm, player.stageOffset);
	if (!beat) return -1;

	// 按这一拍的触发时刻判定：时间戳正好落在拍点上时，开始与结束那一拍都会点亮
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
		<!-- 四条直边槽切出接缝：矩形长边平行，接缝两侧因此平行 -->
		<mask
			id={maskId}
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

	<g mask="url(#{maskId})">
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
		/* 熄灭较慢、点亮较快 */
		transition: stroke 280ms ease-out;
	}

	.beat-ring path[data-active="true"] {
		stroke: var(--music-accent-strong);
		transition-duration: 70ms;
	}
</style>
