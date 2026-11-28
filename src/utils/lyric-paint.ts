/**
 * 歌词涂装 → CSS 渐变
 *
 * 解析侧（`lrc.ts`）只保存颜色与停靠点，具体写到 CSS 里的字符串在这里生成，
 * 因为同一段涂装要有亮 / 暗两套结果，而主题模式只有渲染侧知道。
 *
 * 亮暗默认由同一套颜色自动推导：亮色模式往 #111 混、暗色模式往 #fff 混，
 * 与 `--music-accent-strong` 的做法一致，保证任意色相都能在两种底色上读清。
 * 显式写了 `{c:亮|暗}` 时不再校正——作者已经为两种模式各选了一次。
 */
import type { LyricPaint, LyricStop } from "@/utils/lrc";

/** 亮色模式的混色比例（与 `--music-accent-strong` 对齐） */
const LIGHT_KEEP = 92;
/** 暗色模式的混色比例 */
const DARK_KEEP = 88;

/**
 * 把一个基准色按模式混向对比方向：亮色混 8% 黑、暗色混 12% 白。
 *
 * 歌词涂装和单曲主题色共用这一条配方（`MusicStage` 的 accent 推导也用它），
 * 改比例时两边一起变——需要区分的是「显式给了两套颜色」的情况，那种不混。
 */
export function autoMix(color: string, mode: "light" | "dark"): string {
	return mode === "light"
		? `color-mix(in oklab, ${color} ${LIGHT_KEEP}%, #111)`
		: `color-mix(in oklab, ${color} ${DARK_KEEP}%, #fff)`;
}

const cache = new WeakMap<LyricPaint, { light: string; dark: string }>();

function resolveStop(
	stop: LyricStop,
	mode: "light" | "dark",
	explicit: boolean,
): string {
	// 显式两套颜色 / 主题色变量：原样使用（主题变量本身已经按模式处理过）
	if (explicit || stop.color.startsWith("var(")) return stop.color;

	return autoMix(stop.color, mode);
}

/**
 * 生成一段涂装在亮 / 暗两种模式下的 `linear-gradient(...)`。
 *
 * 结果按涂装对象缓存：解析出的同一段涂装会被同一行的多个 span 共用，
 * 没必要为每个 span 重算字符串。
 */
export function paintGradients(paint: LyricPaint): {
	light: string;
	dark: string;
} {
	const cached = cache.get(paint);
	if (cached) return cached;

	const explicit = paint.dark !== null;
	const direction = paint.axis === "y" ? "to bottom" : "to right";

	const build = (mode: "light" | "dark"): string => {
		const stops =
			explicit && mode === "dark" ? (paint.dark ?? paint.stops) : paint.stops;

		const list = stops.map((stop) => {
			const color = resolveStop(stop, mode, explicit);
			return stop.at === null
				? color
				: `${color} ${(stop.at * 100).toFixed(2)}%`;
		});

		return `linear-gradient(${direction}, ${list.join(", ")})`;
	};

	const value = { light: build("light"), dark: build("dark") };
	cache.set(paint, value);
	return value;
}
