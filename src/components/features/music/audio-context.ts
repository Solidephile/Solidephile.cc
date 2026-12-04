/**
 * 共享的音频图谱（仅用于频谱分析）
 *
 * 必须遵守的约束：
 *  1. `createMediaElementSource()` 对同一个 `<audio>` 只能调用一次，第二次会抛出
 *     `InvalidStateError`；
 *  2. 媒体元素一旦接入 AudioContext，声音就只能从图谱出口输出——context 处于
 *     suspended 状态时输出为**静音**，因此每次都需要调用 `resume()`；
 *  3. `<audio>` 必须带 `crossorigin="anonymous"` 才能取得未污染的数据流，而 CORS
 *     未放行时元素会直接触发 `error`（并非静音）。播放器的兜底逻辑会调用
 *     `markAnalyserUnavailable()`，此后这里不再尝试建立图谱。
 *
 * 节拍器（TimingDebug）使用独立的 AudioContext：它只在 `?debug=1` 下存在。
 */

let context: AudioContext | null = null;
let analyser: AnalyserNode | null = null;
/** 已经接过图谱的元素：换元素要新建 source，但复用 context / analyser */
let attached: HTMLAudioElement | null = null;
/** 当前接在图谱里的 source；换元素前必须断开，否则旧元素会一直挂在 analyser 上 */
let source: MediaElementAudioSourceNode | null = null;
/**
 * 建图失败过的元素：同一个元素不再重试（`createMediaElementSource` 对同一元素只会成功一次）。
 * 换元素后仍可正常建立图谱，因此不把整个页面标记为不可用。
 */
const failedElements = new WeakSet<HTMLAudioElement>();
let unavailable = false;

/** 是否已经确定「这台设备 / 这个来源用不了频谱」 */
export function isAnalyserUnavailable(): boolean {
	return unavailable;
}

/** 标记为不可用：后续不再尝试建图（由播放器的 error 兜底触发） */
export function markAnalyserUnavailable(): void {
	unavailable = true;
}

/**
 * 这个 context 自身的输出延迟（秒）。
 * 设备尚未真正输出过声音时该值可能偏小，因此采样需要连续进行多次后再确定取值。
 */
export function contextLatency(ctx: AudioContext): number {
	return (ctx.baseLatency ?? 0) + (ctx.outputLatency ?? 0);
}

export function getAnalyser(): AnalyserNode | null {
	return analyser;
}

/**
 * 在用户手势中提前把图谱启动（在播放之前调用）。
 *
 * 必须等到 context 真正进入 running 状态：若在播放中途才把元素接入图谱，或者
 * context 尚未开始渲染就开始播放，媒体渲染器会重连一次，这一次播放会与时钟错开
 * （节拍器与格子偏早），只有暂停后重新播放才能恢复。因此这里先完成一次 resume，
 * 而不是在播放过程中改动路由。
 */
export async function prepareAnalyser(
	element: HTMLAudioElement,
): Promise<void> {
	ensureAnalyser(element);
	await context?.resume().catch(() => undefined);
}

/**
 * 把 `<audio>` 接进图谱（幂等），返回 analyser。
 * 必须在用户手势之后调用，否则创建出来的 context 会处于 suspended 状态。
 * fftSize 等分析窗口参数由调用方设置（频谱组件读自己的配置）。
 */
export function ensureAnalyser(element: HTMLAudioElement): AnalyserNode | null {
	if (unavailable || failedElements.has(element)) return null;

	try {
		context ??= new AudioContext();

		if (!analyser) {
			analyser = context.createAnalyser();
			analyser.connect(context.destination);
		}

		if (attached !== element) {
			// 被替换掉的 <audio> 不能留着连接：每次本地 ↔ 歌单切换都会换一次元素，
			// 不断开的话同一 analyser 上会累积一串已废弃的 source
			source?.disconnect();
			source = context.createMediaElementSource(element);
			source.connect(analyser);
			attached = element;
		}

		void context.resume();
		return analyser;
	} catch (error) {
		console.warn("[music] 频谱初始化失败，已退回普通播放:", error);
		// 只记录这一次失败的元素：上下文数量超限之类的原因可能自行恢复，
		// 元素已被别的 source 占用则换元素后仍可建图。真正「放弃频谱」只由
		// 播放器的 CORS 兜底（`markAnalyserUnavailable`）决定。
		failedElements.add(element);
		return null;
	}
}
