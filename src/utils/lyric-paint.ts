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

/**
 * 竖向渐变的有效范围（占行盒高度的比例）。
 *
 * 行盒里字形墨迹并没有铺满：马路口圆体 24px 字号下，行盒 37.8px、墨迹约
 * 9.2–32.2px（24%–85%），上下各有一截是行距和字体留白。均分停靠点直接铺满
 * 行盒时，第一个颜色整段落在字面上方 —— 三色竖向渐变里第一个颜色「看不见」
 * 就是这么回事。没写 `@位置` 时把停靠点映射到墨迹范围里，颜色才都落在字上。
 */
const VERTICAL_INK_START = 0.24;
const VERTICAL_INK_END = 0.86;

/**
 * 计算停靠点位置：只有「竖向 + 全部没写 `@位置` + 至少两色」才重映射，
 * 写了位置的交给作者自己控制；横向渐变直接铺满字宽，不需要校正。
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
	// 显式两套颜色 / 主题色变量：原样使用（主题变量本身已经按模式处理过）
	if (explicit || stop.color.startsWith("var(")) return stop.color;

	return autoMix(stop.color, mode);
}

/**
 * 生成一段涂装在亮 / 暗两种模式下的 `linear-gradient(...)`。
 *
 * 结果按涂装对象缓存：解析出的同一段涂装会被同一行的多个 span 共用，
 * 没必要为每个 span 重算字符串。
 *
 * 插值空间显式写成 `in oklab`：自动推导的颜色是 `color-mix(in oklab, …)`，
 * 浏览器会跟着在 oklab 里插值；而显式写了 `{c:亮|暗}` 时停靠点是原始 hex，
 * 不指定就会退回 sRGB —— 同一个语法因为写没写竖线而换一套插值空间，很难解释。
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
