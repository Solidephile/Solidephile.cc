/**
 * 音乐相关的类型
 *
 * `MusicTrack` 是「一首歌」的唯一形状：播放器、索引页与单曲页均使用它。
 *
 * 引擎（`MusicManager` 中的 `is:inline` 脚本）内部仍使用 `name / artist / url / pic`
 * 这套旧字段名，属于引擎的私有协议，仅出现在 `player.svelte.ts` 的 `fromManager` /
 * `toManager` 与 `MusicManager.astro` 的 props 映射中，不得扩散到其他模块。
 */

/** 一首歌 */
export type MusicTrack = {
	title: string;
	artist: string;
	/** 音频地址（本地曲目位于 R2，网易云为 CDN 直链） */
	audio: string;
	/** 封面地址 */
	cover: string;
	/** 时长（秒）；未知时为零（网易云曲目没有该信息） */
	duration: number;
	/**
	 * 节拍：BPM 与第一拍在音频时间轴上的位置（秒）。
	 * 仅本地曲目具有；缺省表示没有节拍信息，节拍特效随之停用。
	 */
	bpm?: number;
	offset?: number;
	/**
	 * 原始 `.lrc` 文本（可为增强格式）。导航栏播放器用它运行时获取歌词，
	 * 解析统一在页面控制器中完成（见 player.svelte.ts 的 fm:lyrics-raw）。
	 */
	lrc?: string;
	/** 本地曲目的路由 slug；网易云曲目没有单曲页 */
	slug?: string;
};

/** 本地曲目：内容集合中的完整元数据，比分发给播放器的部分多若干内容字段 */
export type LocalMusicTrack = MusicTrack & {
	/** 发行日期 YYYY-MM-DD */
	published: string;
	category: string;
	tags: string[];
};

/**
 * 索引页的一行。
 * 并非另一种曲目：`track` 是同一个 `MusicTrack`，其余字段仅为列表额外显示的元数据
 * （网易云的行没有这些字段，因此全部可选）。
 */
export type MusicListEntry = {
	track: MusicTrack;
	/** 发行年份（由 published 截取） */
	year?: string;
	category?: string;
	tags?: string[];
};
