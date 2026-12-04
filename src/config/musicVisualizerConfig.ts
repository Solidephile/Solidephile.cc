/**
 * 单曲页频谱可视化
 *
 * 全局默认值；每首歌可在 frontmatter 的 `theme.spectrum` 中局部覆写
 * （只写需要修改的字段，其余继承此处）。
 */
export type MusicVisualizerConfig = {
	/**
	 * 总开关：关闭后不创建 AudioContext，也不将 `<audio>` 接入音频图谱。
	 *
	 * 元素本身在创建时就带 `crossorigin="anonymous"`，与此开关无关。原因在于：
	 * 非 CORS 加载的元素一旦接入图谱会直接静音（不产生报错，error 兜底也无法捕获），
	 * 比加载失败更难排查，因此始终按 CORS 加载；若 CDN 未放行当前来源，元素会触发
	 * error，播放器的兜底逻辑会换用不带该属性、且未接入图谱的新元素重试一次，
	 * 放弃频谱以保住播放。
	 */
	enable: boolean;
	/** 竖条数量 */
	bars: number;
	/** 竖条区域高度（CSS 像素），不含下方倒影 */
	height: number;
	/** 颜色；空串 = 跟随主题色 `--music-accent` */
	color: string;
	/** AnalyserNode 的时间平滑（0~1，越大越平滑、响应越慢） */
	smoothing: number;
	/** 峰值回落速度（每帧减少的比例，越大掉得越快） */
	peakDecay: number;
	/**
	 * 噪声底（0~1）。字节频谱中音乐的大部分能量落在高位，不减去底噪会导致
	 * 每根竖条都顶到上限。
	 */
	floor: number;
	/**
	 * 压缩曲线（指数越大压制越强）。拉开高位区间内的能量差异才能体现高低差；
	 * 响应过于敏感时调小，仍无差别时调大。
	 */
	curve: number;
	/**
	 * FFT 大小。左侧若干竖条不动且同时顶到上限，主要原因是该值偏小：bin 数不足时
	 * 对数分段下前几根会落到同一个 bin 上。调大后才能区分，额外开销可忽略
	 * （FFT 在音频线程中计算）。
	 */
	fftSize: number;
	/** 下方倒影高度与柱高的比例；取零表示不绘制倒影 */
	reflect: number;
};

export const musicVisualizerConfig: MusicVisualizerConfig = {
	enable: true,
	bars: 32,
	height: 48,
	color: "",
	smoothing: 0.05,
	peakDecay: 0.02,
	floor: 0.05,
	curve: 1.8,
	fftSize: 4096,
	reflect: 0.4,
};
