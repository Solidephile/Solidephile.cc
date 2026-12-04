<script lang="ts">
import { onMount } from "svelte";
import { navigateToPage } from "@/utils/navigation-utils";
import { player } from "./player.svelte";

/**
 * 单曲页 URL ↔ 当前曲目的双向同步（无 UI）
 *
 * - URL 变为 `/music/<slug>/`（首次进入、后退/前进、点击链接）→ 将本地队列切换到该曲目，
 *   并沿用当前播放状态：正在播放则继续播放，暂停或未播放则仅加载。
 * - 播放器切换到其他本地曲目（导航栏列表、上一首/下一首、自动连播）→ 单曲页随之导航；
 *   手动切歌使用 push，自动连播使用 replace，避免历史记录堆积整张歌单。
 *
 * 索引页与其他页面不跟随（在索引页选歌不应触发导航）；云端曲目没有单曲页，直接忽略。
 */
const SONG_PATH = /^\/music\/([^/]+)\/?$/;

function pageSlug(): string | null {
	const match = SONG_PATH.exec(location.pathname);
	return match ? decodeURIComponent(match[1]) : null;
}

/** 同一目标只导航一次（swup 过渡期间可能连续收到事件） */
let pendingUrl = "";
let pendingTimer: ReturnType<typeof setTimeout> | undefined;

function syncFromUrl(): void {
	const slug = pageSlug();
	if (!slug) return;

	const list = player.getLocalTracks();
	const index = list.findIndex((track) => track.slug === slug);
	if (index < 0) return;

	// 当前已是该曲目（刚由播放事件驱动导航到达）时不做处理，避免来回跳转
	if (player.track?.slug === slug) return;

	// 沿用播放状态：正在播放则继续播放，暂停则仅加载。
	// 此处不应只展示而不接管播放状态——否则页面播放条与导航栏会各自显示一份进度。
	player.playLocalList(list, index, player.playing);
}

/** `fm:track` 的 detail 是引擎的线上格式；这边只用到 slug 和两个标记 */
type TrackEvent = {
	track?: { slug?: string };
	auto?: boolean;
	autoPlay?: boolean;
};

function syncToUrl(detail: TrackEvent): void {
	const slug = pageSlug();
	if (!slug) return;

	const track = detail.track;
	if (!track?.slug || track.slug === slug) return;

	// 仅「开始播放某曲目」视为切歌：管理器初始化或更换队列时只加载不播放的情况应跳过
	if (detail.autoPlay !== true) return;

	const url = `/music/${track.slug}/`;
	if (pendingUrl === url) return;

	pendingUrl = url;
	if (pendingTimer) clearTimeout(pendingTimer);
	pendingTimer = setTimeout(() => {
		pendingUrl = "";
	}, 1000);

	// 单曲页之间切歌：布局不变，保留滚动位置，避免把读者从歌词或介绍处带回页面顶部
	navigateToPage(url, {
		replace: detail.auto === true,
		keepScroll: true,
	});
}

function onTrack(event: Event): void {
	const detail = (event as CustomEvent<TrackEvent>).detail;
	syncToUrl(detail ?? {});
}

onMount(() => {
	player.connect();
	window.addEventListener("fm:track", onTrack);

	// 首次进入不等 swup：swup 不可用时 `page:view` 永远不会触发，直接打开 / 刷新单曲页
	// 就不会把队列切到该曲目。管理器初始化完成后再补一次，覆盖 island 早于管理器就绪的情况。
	syncFromUrl();
	window.addEventListener("fm:init", syncFromUrl);

	let bound = false;
	const bindSwup = (): void => {
		if (bound) return;

		const hooks = window.swup?.hooks;
		if (!hooks?.on) {
			document.addEventListener("swup:enable", bindSwup, { once: true });
			return;
		}

		hooks.on("page:view", syncFromUrl);
		bound = true;
	};

	bindSwup();

	return () => {
		window.removeEventListener("fm:track", onTrack);
		window.removeEventListener("fm:init", syncFromUrl);
		document.removeEventListener("swup:enable", bindSwup);
		window.swup?.hooks?.off?.("page:view", syncFromUrl);
		if (pendingTimer) clearTimeout(pendingTimer);
	};
});
</script>

<!-- 无 UI：只负责「URL 变 → 换曲目」和「换曲目 → URL 变」 -->
