/**
 * 节拍计算
 *
 * 先假定节拍等间距：第 n 拍落在 `offset` 之后第 n 个拍长处，拍长由 BPM 换算，
 * `offset` 为第一拍的位置。该假设对绝大多数流行曲成立；遇到变速曲时再引入 beats 数组，
 * 调用方只依赖这里返回的结构。
 */

export type BeatState = {
	/** 一拍多少秒 */
	spb: number;
	/** 当前是第几拍（从 0 开始；offset 之前会是负数） */
	beat: number;
	/** 在一拍里的位置：0 = 刚踩上，趋近 1 = 快到下一拍 */
	phase: number;
	/** 距离下一拍还有多少秒 */
	nextIn: number;
};

export function beatState(
	time: number,
	/** 缺省表示该曲目没有节拍信息（网易云曲目），此时不渲染节拍特效 */
	bpm: number | undefined,
	offset: number | undefined,
): BeatState | null {
	if (bpm === undefined || !Number.isFinite(bpm) || bpm <= 0) return null;

	const spb = 60 / bpm;
	const position = (time - (offset ?? 0)) / spb;
	const beat = Math.floor(position);
	const phase = position - beat;

	return { spb, beat, phase, nextIn: (1 - phase) * spb };
}

/**
 * 计算当前这一拍的触发时刻（秒）。
 *
 * 节拍特效是否触发按触发时刻判断，而非按当前帧时刻：当时间戳正好落在拍点上时，
 * 起始时刻恰好位于拍点、判定成立；结束那一拍的闪烁也能在其区间之后按自身衰减完成，
 * 不会被直接截断。
 */
export function beatTriggerTime(state: BeatState, time: number): number {
	return time - state.phase * state.spb;
}

/**
 * 判断触发时刻是否落在特效区间内（闭区间）。
 *
 * `windows` 为空表示未配置，全曲都显示特效（保持原有行为）。
 * 反向区间（结束早于开始）按数值大小互换端点，单点区间同样判定为命中。
 */
export function inEffectWindow(
	windows: readonly (readonly number[])[] | undefined,
	triggerTime: number,
): boolean {
	if (!windows || windows.length === 0) return true;

	for (const range of windows) {
		const from = range[0];
		const to = range[1];
		if (typeof from !== "number" || typeof to !== "number") continue;
		if (!Number.isFinite(from) || !Number.isFinite(to)) continue;

		const start = Math.min(from, to);
		const end = Math.max(from, to);
		if (triggerTime >= start && triggerTime <= end) return true;
	}

	return false;
}
