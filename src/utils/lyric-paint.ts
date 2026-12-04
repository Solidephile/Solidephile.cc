/**
 * 歌词涂装 → CSS 渐变
 *
 * 解析侧（`lrc.ts`）只保存颜色与停靠点，具体写到 CSS 里的字符串在这里生成，
 * 因为同一段涂装要有亮 / 暗两套结果，而主题模式只有渲染侧知道。
 *
 * 亮暗默认由同一套颜色自动推导：亮色模式向深色混合、暗色模式向白色混合，
 * 与 `--music-accent-strong` 的做法一致，保证任意色相都能在两种底色上读清。
 * 显式写了 `{c:亮|暗}` 时不再校正——作者已经为两种模式各选了一次。
 */
import type { LyricPaint, LyricStop } from "@/utils/lrc";

/** 亮色模式的混色比例（与 `--music-accent-strong` 对齐） */
const LIGHT_KEEP = 92;
/** 暗色模式的混色比例 */
const DARK_KEEP = 88;

/**
 * 把一个基准色按模式混向对比方向：亮色模式向深色混合，暗色模式向白色混合。
 *
 * 歌词涂装和单曲主题色共用这一条配方（`MusicStage` 的 accent 推导也用它），
 * 改比例时两边一起变。显式给出两套颜色时不做混合，不属于这条配方。
 */
export function autoMix(color: string, mode: "light" | "dark"): string {
	return mode === "light"
		? `color-mix(in oklab, ${color} ${LIGHT_KEEP}%, #111)`
		: `color-mix(in oklab, ${color} ${DARK_KEEP}%, #fff)`;
}

const cache = new WeakMap<LyricPaint, { light: string; dark: string }>();

/**
 * 竖向渐变的有效范围（占行盒高度的比例）。
 *
 * 行盒高于字形墨迹：歌词字体（Maruko Gothic）下上下各留出部分行距与字体留白。
 * 均分停靠点直接铺满行盒时，首个颜色会整段落在字面上方——多色竖向渐变因此
 * 少读出一色。未写 `@位置` 时，停靠点映射到墨迹范围
 * （`VERTICAL_INK_START`~`VERTICAL_INK_END`），颜色才都落在字面上。
 */
const VERTICAL_INK_START = 0.24;
const VERTICAL_INK_END = 0.86;

/**
 * 计算停靠点位置：只有「竖向 + 全部未写 `@位置` + 多个停靠点」才重映射，
 * 写了位置的由作者自行控制；横向渐变直接铺满字宽，不需要校正。
 */
function stopPositions(
	stops: LyricStop[],
	axis: LyricPaint["axis"],
): number[] | null {
	if (axis !== "y" || stops.length < 2) return null;
	if (stops.some((stop) => stop.at !== null)) return null;

	const span = VERTICAL_INK_END - VERTICAL_INK_START;

	return stops.map(
		(_, index) => VERTICAL_INK_START + (span * index) / (stops.length - 1),
	);
}

function resolveStop(
	stop: LyricStop,
	mode: "light" | "dark",
	explicit: boolean,
): string {
	// 显式给出两套颜色，或值本身是主题色变量：原样使用（主题变量已按模式处理）
	if (explicit || stop.color.startsWith("var(")) return stop.color;

	return autoMix(stop.color, mode);
}

/**
 * 生成一段涂装在亮 / 暗两种模式下的 `linear-gradient(...)`。
 *
 * 结果按涂装对象缓存：解析出的同一段涂装会被同一行的多个 span 共用，
 * 否则每个 span 都要重复拼装字符串。
 *
 * 插值空间显式写成 `in oklab`：自动推导的颜色是 `color-mix(in oklab, …)`，
 * 浏览器会跟着在 oklab 里插值；而显式写了 `{c:亮|暗}` 时停靠点是原始 hex，
 * 不指定就会退回 sRGB——同一语法会因是否写竖线而使用不同的插值空间。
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
		const positions = stopPositions(stops, paint.axis);

		const list = stops.map((stop, index) => {
			const color = resolveStop(stop, mode, explicit);
			const at = positions ? positions[index] : stop.at;

			return at === null ? color : `${color} ${(at * 100).toFixed(2)}%`;
		});

		return `linear-gradient(in oklab ${direction}, ${list.join(", ")})`;
	};

	const value = { light: build("light"), dark: build("dark") };
	cache.set(paint, value);
	return value;
}
