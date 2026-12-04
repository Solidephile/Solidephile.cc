/**
 * 本地曲目列表（构建期）
 *
 * 管理器、音乐索引页与单曲页都从这里取同一份有序本地歌单，
 * 顺序为先按 frontmatter 的 `order` 升序（未填写的排在后面），再按发行日期升序。
 * 歌词以 `.lrc` 原文（增强格式）提供，解析在页面侧完成，见 player.svelte.ts。
 */

import { getCollection } from "astro:content";
import type { LocalMusicTrack } from "@/types/music";

export async function getLocalMusicTracks(): Promise<LocalMusicTrack[]> {
	const lrcFiles = import.meta.glob("/src/content/music/*.lrc", {
		query: "?raw",
		import: "default",
		eager: true,
	}) as Record<string, string>;

	const entries = await getCollection("music", (entry) => !entry.data.draft);
	const rank = (entry: (typeof entries)[number]): number =>
		entry.data.order ?? Number.MAX_SAFE_INTEGER;

	/** 读取同名 `.lrc`：缺失时在构建日志里给出提示，而不是静默得到空歌词 */
	const readLrc = (slug: string): string => {
		const raw = lrcFiles[`/src/content/music/${slug}.lrc`];
		if (raw === undefined) {
			console.warn(
				`[music] 缺少歌词文件 src/content/music/${slug}.lrc：${slug} 的歌词将为空`,
			);
		}
		return raw ?? "";
	};

	return entries
		.sort(
			(a, b) =>
				rank(a) - rank(b) ||
				a.data.published.getTime() - b.data.published.getTime(),
		)
		.map((entry) => ({
			slug: entry.id,
			title: entry.data.title,
			artist: entry.data.artist,
			audio: entry.data.audio,
			cover: entry.data.cover,
			duration: entry.data.duration,
			bpm: entry.data.bpm,
			offset: entry.data.offset,
			// 增强格式原文直接交给管理器：解析由页面控制器完成（引擎无法 import lrc.ts）
			lrc: readLrc(entry.id),
			published: entry.data.published.toISOString().slice(0, 10),
			category: entry.data.category,
			tags: entry.data.tags,
		}));
}
