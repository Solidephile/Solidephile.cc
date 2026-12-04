/**
 * 歌词解析：增强 LRC
 *
 * 设计原则是「标准 LRC 是它的子集」：不写任何扩展标记的 .lrc 也能直接解析，
 * 需要逐字、换色或翻译时再往行里插入标记。
 *
 *   [mm:ss.xx]正文                       行时间
 *   [mm:ss.xx]正文<mm:ss.xx>后续          <mm:ss.xx> = 逐字时间，写在「从这个时刻
 *                                        开始唱」的字或词前面
 *   [mm:ss.xx]正文<mm:ss.xx>              行尾单独一个时间戳、后面没有正文 = 最后
 *                                        一段的结束时间（不写则按固定时长收尾）
 *   [mm:ss.xx]{c:#hex}彩色文字            {c:#hex} = 从这里开始换色，直到下一个
 *                                        {c:} 或行尾（不需要闭合标签）
 *   [mm:ss.xx]{c:#a,#b}渐变             多色 = 渐变；前缀 y 纵向、s 只在本段，
 *                                        竖线后是暗色模式的一套颜色
 *   [mm:ss.xx]正文{tr:翻译}               {tr:…} = 整行翻译，渲染时会被摘除；
 *                                        译文里可以再写 {c:…}，语法与正文相同
 *   [mm:ss.xx]{int:mm:ss.xx}              间奏声明：从行时间到 {int:…} 为止是间奏，
 *                                        解析时自动生成一行「• • •」（点位依次扫过）；
 *                                        `int` 是 interlude 的缩写，也可写 interlude / intro
 *   [def:名字=颜色]                       颜色变量（不是带时间戳的行）：亮暗两套用竖线
 *                                        隔开，值可以写 {c:} 的完整语法；正文写
 *                                        {c:$名字} 引用，改色只改这一行
 *
 * 容错规则：
 *   - 一行可以带多个行时间标签（副歌复用同一句），展开为多行；
 *   - 传统双语 LRC（同一时间戳的相邻行、都没有 {tr:}）把后一行视为前一行译文。
 *
 * 分隔符同时接受 `.` 和 `:`（后者为老式写法），小数位位数不受限制，按位数换算。
 *
 * 段内的空格、标点与符号会拆到 `LyricSpan.lead` / `.tail`：渲染时它们与正片一起
 * 扫过，扫过的时间按实测字宽分配——标点占自身宽度的比例，纯空格不计宽度，
 * 因此 `ば　` 这类长音不会被段尾的空格拖慢（见 `LyricsView` 的 `spanMetrics`）。
 *
 * 新增其他文本样式时：给 `LyricSpan` 增加字段，在 `parseBody` 的标签分支里识别，
 * 再在渲染侧读取。
 */

/**
 * 渐变的一个停靠点。
 *
 * 颜色只接受十六进制与 `accent`（主题强调色）：前者由本地色域控制，
 * 后者交给站点主题，避免歌词色与主题色完全脱节。
 */
export type LyricStop = {
	/** 颜色：`#rgb` / `#rrggbb` / `#rrggbbaa`，或 `accent` */
	color: string;
	/** 在渐变里的位置（0..1）；null 表示按顺序均分 */
	at: number | null;
};

/**
 * 一段（或一行）文字的涂装。
 *
 * 单停靠点为纯色，多停靠点为渐变；暗色模式默认按同一套颜色自动推导，
 * 也可以显式给出第二套（`{c:亮|暗}`）。
 */
export type LyricPaint = {
	stops: LyricStop[];
	/** 渐变方向：x = 横向（默认），y = 纵向 */
	axis: "x" | "y";
	/** 渐变铺满整行（默认，跨段连续）还是只在当前段内 */
	scope: "line" | "span";
	/** 暗色模式专用的一套停靠点；null 表示自动推导 */
	dark: LyricStop[] | null;
};

/** 一行歌词里的一段文字（逐字与换色的最小单元） */
export type LyricSpan = {
	/** 正片文字：参与逐字渐变的片段（空格与标点已拆到 lead、tail） */
	text: string;
	/** 段首的空格、标点与符号：与正片一起扫过，时间按实测字宽分配（纯空格不计宽度） */
	lead: string;
	/** 段尾的空格、标点与符号：与正片一起扫过，时间按实测字宽分配（纯空格不计宽度） */
	tail: string;
	/**
	 * 这一段开始唱的时间（秒）。
	 * null 表示没有逐字时间，跟随整行时间。
	 */
	t: number | null;
	/** 这一段自身的颜色（十六进制）；空串表示跟随行色或主题色 */
	color: string;
	/** 这一段的渐变涂装；undefined 表示使用纯色 `color` 或主题色 */
	paint?: LyricPaint;
};

export type LyricLine = {
	/** 整行开始时间（秒） */
	t: number;
	/**
	 * 行尾结束时间（秒）。
	 * 写法是在最后一个字之后、整行末尾单独写一个不带正文的时间戳，
	 * 表示最后一段线性填到哪个时刻；null 表示未写，由渲染侧按固定时长收尾。
	 */
	end: number | null;
	/** 去掉所有标记后的纯文本 */
	text: string;
	/** 翻译；空串表示没有 */
	translation: string;
	/**
	 * 译文的逐段涂装（无逐字时间，整行一起点亮）。
	 * 为空表示译文只有一行纯文本：跟随原文的涂装（行色 / 渐变）或主题色。
	 * 译文里写 `{c:…}` 时按同样的语法拆段，可以只给某几个词上色。
	 */
	translationSpans?: LyricSpan[];
	/** 整行颜色（行首第一个 {c:} 视为整行色）；空串表示使用主题色 */
	color: string;
	/** 整行的渐变涂装（行首第一个 {c:}）；undefined 表示纯色或主题色 */
	paint?: LyricPaint;
	/** 逐字与换色片段，至少一段 */
	spans: LyricSpan[];
};

/**
 * 歌词感知提前量（毫秒）。
 *
 * 渲染时将播放时间整体前移，使高亮与滚动略早于歌声。`.lrc` 中保存的是音频真实时间
 * （本地曲目取自谱面的 note 时间），提前量只在渲染侧生效、不写入文件：
 * 文件时间可以直接与调试面板的播放位置对照，不同来源的歌词也不会各自偏移。
 *
 * 单曲页（`LyricsView`）与导航栏播放器共用这一个值：后者通过 `MusicPlayer.astro`
 * 的 `define:vars` 获取，不应在 inline 脚本里另写一份。
 */
export const LYRIC_LEAD_MS = 300;

const LINE_TAG_RE = /^\[(\d{1,3}):(\d{1,2})(?:[.:](\d+))?\]/;
const WORD_TAG_RE = /^<(\d{1,3}):(\d{1,2})(?:[.:](\d+))?>/;

/**
 * 颜色变量声明行：`[def:名字=颜色]`。
 *
 * 写法与标准 LRC 的元数据标签一致（标准播放器同样会忽略它），因此可以放在
 * 文件顶部。名字与颜色之间只用第一个 `=` 分隔，颜色本身可以含逗号、竖线与空格。
 */
const DEF_LINE_RE = /^\[def:([^=\]\s]+)=(.+)\]$/i;

/** 颜色变量表：名字（小写）→ `{c:}` 值的原文 */
type VariableMap = Map<string, string>;

/** `{c:…}` 的整个颜色部分就是一个变量引用 */
const VAR_WHOLE_RE = /^\$([^,\s|@]+)$/;

/** 颜色表里的一项变量引用，可以带 `@位置` */
const VAR_STOP_RE = /^\$([^,\s|@]+)(?:@(\d*\.?\d+))?$/;

/** 变量当作单个颜色使用时的合法值 */
const PLAIN_COLOR_RE = /^(#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|accent)$/i;

function toSeconds(minute: string, second: string, fraction?: string): number {
	// 按小数位数换算，位数不限；用字符串解析避免 10 ** 位数 溢出成 Infinity
	const tail = fraction ? Number(`0.${fraction}`) : 0;

	return Number.parseInt(minute, 10) * 60 + Number.parseInt(second, 10) + tail;
}

/** 一行解析结果：歌词正文之外，还可能带 `{int:…}` 声明的间奏结束时间 */
type ParsedBody = Omit<LyricLine, "t" | "translationSpans"> & {
	/** 译文的逐段涂装；没有译文时为空数组 */
	translationSpans: LyricSpan[];
	/** `{int:…}` 的结束时间（秒）；null 表示这一行不是间奏声明 */
	interludeEnd: number | null;
};

/** 一条间奏声明，最终会展开成一行「• • •」 */
type Interlude = {
	/** 开始时间（秒），即这一行的行时间 */
	start: number;
	/** 结束时间（秒），即 `{int:…}` 的值 */
	end: number;
	/** 行色；空串 = 主题色 */
	color: string;
	/** 行渐变；undefined = 纯色 / 主题色 */
	paint?: LyricPaint;
	/** 译文（间奏行也可以带 `{tr:…}`）；空串表示没有 */
	translation: string;
	/** 译文的逐段涂装；为空表示跟随行色 */
	translationSpans?: LyricSpan[];
};

/** 一行间奏显示几个点：与手写的 intro 行一致 */
const INTERLUDE_DOTS = 3;

/** 不参与渐变时间的「装饰字符」：空白、标点、符号（♪ 、• 之类） */
const DECO_CHAR_RE = /[\s\p{P}\p{S}]/u;

/**
 * 把一段文字拆为「前置装饰 / 正片 / 后置装饰」。
 *
 * 装饰字符不并入正片的渐变盒子：渲染侧按「正片 / 装饰」的实测宽度分配扫过时间，
 * 标点占自身宽度的比例、速度与正片一致，纯空格不计宽度、不占时间——因此
 * `ば　` 这类长音不会被段尾的空格拖慢，`よ、` 的标点又能随之一同扫过。
 * 若不拆分，渐变按整段宽度推进，标点与空格会分走本该属于正片的时间。
 */
function splitDeco(raw: string): { lead: string; text: string; tail: string } {
	const chars = [...raw];
	let start = 0;
	while (start < chars.length && DECO_CHAR_RE.test(chars[start])) start += 1;

	let end = chars.length;
	while (end > start && DECO_CHAR_RE.test(chars[end - 1])) end -= 1;

	return {
		lead: chars.slice(0, start).join(""),
		text: chars.slice(start, end).join(""),
		tail: chars.slice(end).join(""),
	};
}

/**
 * 解析 `{int:…}` 里的结束时间。
 *
 * 优先按 `mm:ss` / `mm:ss.xx` 时间戳解析（与行时间标签同一写法），
 * 纯数字则当作秒数，避免为换算时间差再手写时间格式。
 */
function parseTimeValue(value: string): number | null {
	const match = /^(\d{1,3}):(\d{1,2})(?:[.:](\d+))?$/.exec(value);
	if (match) return toSeconds(match[1], match[2], match[3]);

	const seconds = Number(value);
	return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

/**
 * 把一条间奏声明展开成一行「• • •」。
 *
 * 点位在间奏内均分，末点线性填到结束，与手写的 intro 行保持相同的推进方式。
 * 点作为**正片**加入（不经过 `splitDeco`），逐字模式下渐变才会实际从点上扫过，
 * 而不会被当作标点、把时间全部让给相邻文字。
 */
function makeInterludeLine({
	start,
	end,
	color,
	paint,
	translation,
	translationSpans,
}: Interlude): LyricLine {
	const step = (end - start) / INTERLUDE_DOTS;
	const spans: LyricSpan[] = [];

	for (let i = 0; i < INTERLUDE_DOTS; i += 1) {
		spans.push({
			text: "•",
			// 点之间的空格放在后一段的前导装饰里：照常渲染，但不占用渐变时间
			lead: i === 0 ? "" : " ",
			tail: "",
			t: start + i * step,
			color,
			paint,
		});
	}

	return {
		t: start,
		end,
		text: spans.map((span) => span.lead + span.text + span.tail).join(""),
		translation,
		translationSpans,
		color,
		paint,
		spans,
	};
}

/**
 * 解析 `{c:…}` 的值。
 *
 * 语法：`[方向] [范围] 颜色[,颜色…] [| 暗色模式颜色[,颜色…]]`
 *
 *   - 方向：`x` / `h` 横向（默认），`y` / `v` 纵向；
 *   - 范围：`l` / `line` 整行（默认），`s` / `span` 只在本段；
 *   - 颜色：`#rgb` / `#rrggbb` / `#rrggbbaa`、`accent`（主题强调色），
 *     或 `$名字`（`[def:…]` 定义的颜色变量）；每个颜色可以带 `@位置`（如 `$name@0.4`），
 *     未写则均分；
 *   - `|` 之后是暗色模式专用的一套颜色，不写则由渲染侧自动推导。
 *
 * 整个颜色部分只写一个 `$名字` 时，直接采用变量里存的那套涂装：变量可以存渐变、
 * 也可以自带暗色那一套；此时写在它前面的方向 / 范围会覆盖变量自己的设定。
 * 变量放进颜色表里（`$名字,#fff`）只能当**单色**用，渐变变量那样写不成立。
 *
 * 返回 null 表示这不是一个合法的涂装值，调用方按「原样颜色字符串」处理，
 * 以兼容历史文件中直接写入的任意 CSS 颜色。
 */
function parsePaint(
	raw: string,
	variables: VariableMap,
	depth = 0,
): LyricPaint | null {
	const value = raw.trim();
	if (!value) return null;

	let axis: LyricPaint["axis"] = "x";
	let scope: LyricPaint["scope"] = "line";
	/** 方向 / 范围是否为作者显式写的（引用变量时用于判断覆盖与否） */
	let axisGiven = false;
	let scopeGiven = false;

	const tokens = value.split(/\s+/);
	let index = 0;
	for (; index < tokens.length; index += 1) {
		const token = tokens[index].toLowerCase();
		if (token === "x" || token === "h") {
			axis = "x";
			axisGiven = true;
		} else if (token === "y" || token === "v") {
			axis = "y";
			axisGiven = true;
		} else if (token === "l" || token === "line") {
			scope = "line";
			scopeGiven = true;
		} else if (token === "s" || token === "span") {
			scope = "span";
			scopeGiven = true;
		} else break;
	}

	// 方向与范围之后剩余的部分为颜色表；逗号后允许带空格
	const body = tokens.slice(index).join("");

	// 整个颜色部分是一个变量：变量里可以存整套涂装
	const whole = VAR_WHOLE_RE.exec(body);
	if (whole) {
		const stored = variables.get(whole[1].toLowerCase());
		// 深度上限只用于阻止自引用与循环引用，正常引用不需要深层嵌套
		if (stored === undefined || depth >= 8) return null;

		const paint = parsePaint(stored, variables, depth + 1);
		if (!paint) return null;

		return {
			stops: paint.stops,
			dark: paint.dark,
			axis: axisGiven ? axis : paint.axis,
			scope: scopeGiven ? scope : paint.scope,
		};
	}

	const bar = body.indexOf("|");
	const lightRaw = bar >= 0 ? body.slice(0, bar) : body;
	const darkRaw = bar >= 0 ? body.slice(bar + 1) : null;

	const stops = parseStops(lightRaw, variables);
	if (!stops) return null;

	const dark = darkRaw === null ? null : parseStops(darkRaw, variables);
	if (darkRaw !== null && !dark) return null;

	return { stops, axis, scope, dark };
}

/** 颜色表：逗号分隔，每项是 `颜色[@位置]` */
const PAINT_COLOR_RE =
	/^(#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|accent)(?:@(\d*\.?\d+))?$/i;

/** 规范颜色 token：`accent` 映射到主题强调色变量，十六进制统一转小写 */
function toColor(token: string): string {
	const value = token.toLowerCase();
	return value === "accent"
		? // 主题强调色自带亮暗两套；放在导航栏播放器里时回退到站点主色
			"var(--music-accent-strong, var(--primary))"
		: value;
}

/** 读 `@位置`；未写时返回 null，按顺序均分 */
function parseAt(raw: string | undefined): number | null {
	if (raw === undefined) return null;
	const value = Number(raw);
	return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : null;
}

/**
 * 把单个颜色变量解析成颜色字符串。
 *
 * 变量里可能存的是一整套渐变或带暗色的写法，此类值只能整体引用；放进颜色表里
 * 当作一个停靠点不成立，这里返回 null 让调用方按「解析失败」处理。
 */
function plainVariableColor(
	name: string,
	variables: VariableMap,
): string | null {
	const stored = variables.get(name.toLowerCase());
	if (stored === undefined) return null;

	const match = PLAIN_COLOR_RE.exec(stored.trim());
	return match ? toColor(match[1]) : null;
}

function parseStops(raw: string, variables: VariableMap): LyricStop[] | null {
	const stops: LyricStop[] = [];

	for (const part of raw.split(",")) {
		const text = part.trim();
		if (!text) continue;

		const variable = VAR_STOP_RE.exec(text);
		if (variable) {
			const color = plainVariableColor(variable[1], variables);
			if (color === null) return null;
			stops.push({ color, at: parseAt(variable[2]) });
			continue;
		}

		const match = PAINT_COLOR_RE.exec(text);
		if (!match) return null;

		stops.push({ color: toColor(match[1]), at: parseAt(match[2]) });
	}

	return stops.length > 0 ? stops : null;
}

/** 读一个 `{c:…}` 值：合法涂装返回颜色 + paint，否则按旧的原始颜色字符串处理 */
function readPaintValue(
	value: string,
	variables: VariableMap,
): { color: string; paint?: LyricPaint } {
	const paint = parsePaint(value, variables);
	return paint ? { color: paint.stops[0].color, paint } : { color: value };
}

/**
 * 找到 `{…}` 标签的结尾下标。
 *
 * 允许内部嵌套 `{c:…}`——译文里的颜色写法就是 `{tr:正文{c:#f00}重点}`，
 * 简单的 `indexOf("}")` 会停在里面那个 `}` 上，把译文截断。
 * 找不到时返回负值（调用方按普通文字处理）。
 */
function findTagEnd(raw: string, start: number): number {
	let depth = 0;

	for (let index = start; index < raw.length; index += 1) {
		const char = raw[index];
		if (char === "{") depth += 1;
		else if (char === "}") {
			depth -= 1;
			if (depth === 0) return index;
		}
	}

	return -1;
}

/**
 * 解析译文里的 `{c:…}` 标记。
 *
 * 译文没有逐字时间，所以这里只需要颜色与涂装，`t` 一律为 null、不做
 * 装饰拆分：整行译文在行开始时一起点亮。没有标记时就是一段纯文本。
 */
function parseTranslation(raw: string, variables: VariableMap): LyricSpan[] {
	const spans: LyricSpan[] = [];
	let buffer = "";
	let color = "";
	let paint: LyricPaint | undefined;

	const flush = (): void => {
		if (!buffer) return;
		spans.push({ text: buffer, lead: "", tail: "", t: null, color, paint });
		buffer = "";
	};

	let index = 0;
	while (index < raw.length) {
		if (raw[index] === "{") {
			const close = findTagEnd(raw, index);
			if (close > index) {
				const tag = raw.slice(index + 1, close).trim();
				const cut = tag.indexOf(":");
				const key = (cut >= 0 ? tag.slice(0, cut) : "").trim().toLowerCase();
				const value = cut >= 0 ? tag.slice(cut + 1).trim() : "";

				if (key === "c") {
					flush();
					const next = readPaintValue(value, variables);
					color = next.color;
					paint = next.paint;
					index = close + 1;
					continue;
				}
			}
		}

		buffer += raw[index];
		index += 1;
	}

	flush();
	return spans;
}

/** 解析一行去掉时间标签之后的正文 */
function parseBody(raw: string, variables: VariableMap): ParsedBody {
	const spans: LyricSpan[] = [];
	let translationRaw = "";
	let lineColor = "";
	let linePaint: LyricPaint | undefined;
	let color = "";
	let paint: LyricPaint | undefined;
	/** 下一个逐字时间标记（`<mm:ss.xx>`），只作用于紧随其后的那一段 */
	let pendingTime: number | null = null;
	let buffer = "";
	/** `{int:…}` 声明的间奏结束时间；null 表示这一行没有声明 */
	let interludeEnd: number | null = null;

	const flush = (): void => {
		if (!buffer) return;
		spans.push({
			text: buffer,
			lead: "",
			tail: "",
			t: pendingTime,
			color,
			paint,
		});
		buffer = "";
		pendingTime = null;
	};

	let index = 0;
	while (index < raw.length) {
		const char = raw[index];

		if (char === "<") {
			const match = WORD_TAG_RE.exec(raw.slice(index));
			if (match) {
				flush();
				pendingTime = toSeconds(match[1], match[2], match[3]);
				index += match[0].length;
				continue;
			}
		}

		if (char === "{") {
			const close = findTagEnd(raw, index);
			if (close > index) {
				const tag = raw.slice(index + 1, close).trim();
				const cut = tag.indexOf(":");
				const key = (cut >= 0 ? tag.slice(0, cut) : "").trim().toLowerCase();
				const value = cut >= 0 ? tag.slice(cut + 1).trim() : "";

				if (key === "tr") {
					translationRaw = translationRaw
						? `${translationRaw} ${value}`
						: value;
					index = close + 1;
					continue;
				}

				if (key === "c") {
					flush();
					const next = readPaintValue(value, variables);
					color = next.color;
					paint = next.paint;
					// 出现在任何文字之前的第一个换色标记，同时当作整行色
					if (!lineColor && spans.length === 0) {
						lineColor = color;
						linePaint = paint;
					}
					index = close + 1;
					continue;
				}

				if (key === "int" || key === "interlude" || key === "intro") {
					const parsedEnd = parseTimeValue(value);
					if (parsedEnd !== null) interludeEnd = parsedEnd;
					index = close + 1;
					continue;
				}
			}
		}

		buffer += char;
		index += 1;
	}
	flush();

	// 行尾若只剩一个不带正文的时间戳，它就是最后一段的结束时间。
	// flush() 在推入正文时会清空 pendingTime，因此此处仍保留的值只能来自行尾标记；
	// 标记后若跟有空白，该空白会被推成一段并在下方裁掉，此时改取它的时间。
	let end: number | null = pendingTime;
	if (end === null) {
		const tail = spans[spans.length - 1];
		if (tail && tail.t !== null && tail.text.trim() === "") end = tail.t;
	}

	// 去掉行首行尾空白（保留中间的空格）
	while (spans.length > 0 && spans[0].text.trim() === "") spans.shift();
	if (spans.length > 0) spans[0].text = spans[0].text.replace(/^\s+/, "");

	while (spans.length > 0) {
		const last = spans[spans.length - 1];
		if (last.text.trim() !== "") break;
		spans.pop();
	}
	if (spans.length > 0) {
		const last = spans[spans.length - 1];
		last.text = last.text.replace(/\s+$/, "");
	}

	// 把空格 / 标点从「参与渐变的正片」里拆出去：渲染时它们照常跟着扫过，但时间
	// 按实测字宽分配——标点占自身宽度的比例，纯空格不计宽度，不拖慢相邻文字
	for (const span of spans) {
		const parts = splitDeco(span.text);
		span.lead = parts.lead;
		span.text = parts.text;
		span.tail = parts.tail;
	}

	// 译文里的 `{c:…}` 与正文同一套语法，但译文没有逐字时间：整行一起点亮
	const translationSpans = translationRaw
		? parseTranslation(translationRaw, variables)
		: [];
	const translation = translationSpans
		.map((span) => span.lead + span.text + span.tail)
		.join("");

	return {
		end,
		text: spans.map((span) => span.lead + span.text + span.tail).join(""),
		translation,
		translationSpans,
		color: lineColor,
		paint: linePaint,
		spans,
		interludeEnd,
	};
}

/**
 * 收集 `[def:名字=颜色]` 声明。
 *
 * 先扫描整份文件再解析正文：声明可以放在任何位置，引用的行不一定排在它后面；
 * 同名以最后一次声明为准。声明行本身没有时间戳，解析正文时会自然跳过。
 */
function collectVariables(raw: string): VariableMap {
	const variables: VariableMap = new Map();

	for (const source of raw.split(/\r?\n/)) {
		const match = DEF_LINE_RE.exec(source.trim());
		if (match) variables.set(match[1].toLowerCase(), match[2].trim());
	}

	return variables;
}

/**
 * 解析整份歌词。
 *
 * @param raw .lrc 原文
 */
export function parseLrc(raw: string): LyricLine[] {
	const parsed: LyricLine[] = [];
	/** 间奏声明：正文解析完之后统一展开成「• • •」行 */
	const interludes: Interlude[] = [];
	const variables = collectVariables(raw);

	for (const source of raw.split(/\r?\n/)) {
		const text = source.trim();
		if (!text) continue;

		// 收集行首连续的时间标签（同一句歌词可以挂在多个时间戳上）
		const times: number[] = [];
		let rest = text;
		for (;;) {
			const match = LINE_TAG_RE.exec(rest);
			if (!match) break;
			times.push(toSeconds(match[1], match[2], match[3]));
			rest = rest.slice(match[0].length);
		}

		// [ti:] / [ar:] / [al:] / [by:] / [offset:] 之类没有时间戳的行直接跳过
		if (times.length === 0) continue;

		const body = parseBody(rest, variables);

		// 间奏声明：只在没有正文时生效（`{tr:…}` 允许），并且只接受单个行首时间戳——
		// 一行挂多个时间戳是「副歌复用同一句」的写法，用于间奏会重复使用同一个结束时间。
		// 声明不成立时继续按普通歌词行处理：正文与译文不因声明无效而丢失。
		if (body.interludeEnd !== null) {
			const isInterlude =
				times.length === 1 &&
				body.text.trim() === "" &&
				body.interludeEnd > times[0];

			if (isInterlude) {
				interludes.push({
					start: times[0],
					end: body.interludeEnd,
					color: body.color,
					paint: body.paint,
					translation: body.translation,
					translationSpans: body.translationSpans.map((s) => ({ ...s })),
				});
				continue;
			}
		}

		if (body.text === "" && body.translation === "") continue;

		for (const t of times) {
			parsed.push({
				t,
				end: body.end,
				text: body.text,
				translation: body.translation,
				translationSpans: body.translationSpans.map((s) => ({ ...s })),
				color: body.color,
				paint: body.paint,
				spans: body.spans.map((s) => ({ ...s })),
			});
		}
	}

	parsed.sort((a, b) => a.t - b.t);

	// 双语 LRC 的常见写法：同一时间戳下的相邻行，后一行为前一行译文
	const lines: LyricLine[] = [];
	for (const line of parsed) {
		const prev = lines[lines.length - 1];
		const sameTime = prev !== undefined && Math.abs(prev.t - line.t) < 0.001;
		if (prev && sameTime && !prev.translation && line.text !== "") {
			prev.translation = line.text;
			// 双语 LRC 的第二行本身已经解析过颜色：直接作为译文的涂装
			prev.translationSpans = line.spans.map((s) => ({ ...s, t: null }));
			continue;
		}
		lines.push(line);
	}

	// 间奏展开：区间里已经有真实歌词时跳过（手写歌词优先），避免两种行叠在一起。
	// 结束时间正好等于下一句歌词的开始时间属于正常写法，不算重叠。
	const generated = interludes
		.filter(
			(decl) =>
				!lines.some((line) => line.t >= decl.start && line.t < decl.end),
		)
		.map(makeInterludeLine);

	if (generated.length === 0) return lines;

	return [...lines, ...generated].sort((a, b) => a.t - b.t);
}

/** 当前时间所在的行下标；返回负值表示尚未到达第一行。二分查找，逐帧调用开销足够低 */
export function findActiveIndex(lines: LyricLine[], time: number): number {
	let low = 0;
	let high = lines.length - 1;
	let found = -1;

	while (low <= high) {
		const mid = (low + high) >> 1;
		if (lines[mid].t <= time) {
			found = mid;
			low = mid + 1;
		} else {
			high = mid - 1;
		}
	}

	return found;
}
