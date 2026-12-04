<script lang="ts">
import { onMount } from "svelte";
import LoadingState from "@/components/common/LoadingState.svelte";
import StateMessage from "@/components/common/StateMessage.svelte";
import { player } from "@/components/features/music/player.svelte";
import type { MusicListEntry } from "@/types/music";
import { formatDuration } from "@/utils/time-utils";

/**
 * 音乐索引
 *
 * 切换来源只切换列表，不改动正在播放的曲目；点击整行触发播放，队列为对应来源的整份
 * 歌单，本地曲目的标题额外提供通往详情页的链接。
 */
let { entries }: { entries: MusicListEntry[] } = $props();

type Mode = "local" | "meting";

let mode = $state<Mode>("local");
let metingEntries = $state<MusicListEntry[]>([]);
let metingStatus = $state<"idle" | "loading" | "ready" | "error">("idle");

// 连接全局播放器，才能判断哪一行是当前曲目
onMount(() => player.connect());

const current = $derived(player.track?.audio ?? "");

function isCurrent(entry: MusicListEntry): boolean {
	return current !== "" && current === entry.track.audio;
}

/** 本地行的元数据：artist · 年份 · 时长 · BPM；分类单独渲染为行尾的标签 */
function metaText(entry: MusicListEntry): string {
	const parts = [entry.track.artist];
	if (entry.year) parts.push(entry.year);
	if (entry.track.duration > 0)
		parts.push(formatDuration(entry.track.duration));
	if (entry.track.bpm != null) parts.push(`${entry.track.bpm} BPM`);
	return parts.join(" · ");
}

async function loadMeting(): Promise<void> {
	if (metingStatus === "loading" || metingStatus === "ready") return;

	metingStatus = "loading";
	try {
		const list = await player.loadMeting();
		metingEntries = list.map((track) => ({ track }));
		metingStatus = list.length > 0 ? "ready" : "error";
	} catch {
		metingStatus = "error";
	}
}

function selectMode(next: Mode): void {
	if (mode === next) return;
	mode = next;

	// 切换来源只更换列表，不改动播放队列，正在播放的曲目继续播放；真正的来源切换由点击某一行触发
	if (next === "meting") void loadMeting();
}

function playLocal(entry: MusicListEntry): void {
	player.connect();
	player.toggleTrack(entry.track);
}

function playMetingRow(entry: MusicListEntry, index: number): void {
	if (isCurrent(entry)) {
		// 暂停与继续由播放键负责；点击当前行只执行继续，不执行暂停
		if (!player.playing) player.togglePause();
		return;
	}

	player.playMeting(
		metingEntries.map((item) => item.track),
		index,
	);
}
</script>

<div class="music-index">
	<div class="head">
		<div class="segmented" role="tablist" aria-label="播放来源">
			<button
				type="button"
				role="tab"
				aria-selected={mode === "local"}
				data-active={mode === "local"}
				onclick={() => selectMode("local")}>本地歌曲</button
			>
			<button
				type="button"
				role="tab"
				aria-selected={mode === "meting"}
				data-active={mode === "meting"}
				onclick={() => selectMode("meting")}>网易云歌单</button
			>
		</div>

		<p class="hint">
			{mode === "local"
				? "完整音源 · 独立单曲页"
				: "在线试听 · 无单曲页"}
		</p>
	</div>

	{#if mode === "local"}
		{#if entries.length === 0}
			<StateMessage
				icon="material-symbols:play-circle"
				title="还没有收录歌曲"
			/>
		{:else}
			<ul class="list">
				{#each entries as entry (entry.track.slug ?? entry.track.audio)}
					{@const active = isCurrent(entry)}
					<li class="row" data-active={active}>
						{#if entry.track.cover}
							<img class="cover" src={entry.track.cover} alt="" loading="lazy" />
						{:else}
							<span class="cover cover-empty"></span>
						{/if}

						<div class="body">
							{#if entry.track.slug}
								<a class="title text-90" href={`/music/${entry.track.slug}/`}>
									<span class="title-text">{entry.track.title}</span>
									<!-- 箭头位于链接内部，因此点击标题或箭头都会进入单曲页。文字放在
									     .title-text 内负责截断，箭头不参与收缩 -->
									<svg class="title-arrow" viewBox="0 0 16 16" aria-hidden="true">
										<path d="M6 3l5 5-5 5" />
									</svg>
								</a>
							{:else}
								<span class="title text-90">{entry.track.title}</span>
							{/if}

							<p class="meta">
								{metaText(entry)}
								{#if entry.category}
									<span class="meta-tag">{entry.category}</span>
								{/if}
							</p>
						</div>

						{#if active && player.playing}
							<span class="eq" aria-hidden="true">
								<span></span><span></span><span></span>
							</span>
						{/if}

						<!-- 点击整行就地播放，不跳转页面；标题链接位于其上层，点击标题只执行导航。
						     正在播放的行不提供点击：暂停与继续由播放键负责，避免点击行导致播放中断 -->
						{#if !(active && player.playing)}
							<button
								type="button"
								class="row-hit"
								aria-label={active
									? `继续 ${entry.track.title}`
									: `播放 ${entry.track.title}`}
								onclick={() => playLocal(entry)}
							></button>
						{/if}
					</li>
				{/each}
			</ul>
		{/if}
	{:else if metingStatus === "error"}
		<StateMessage
			variant="error"
			icon="material-symbols:error-outline"
			title="歌单加载失败"
			description="请稍后刷新页面重试"
		/>
	{:else if metingStatus !== "ready"}
		<LoadingState text="正在加载歌单…" />
	{:else}
		<ul class="list">
			{#each metingEntries as entry, index (entry.track.audio)}
				{@const active = isCurrent(entry)}
				<li class="row" data-active={active}>
					{#if entry.track.cover}
						<img class="cover" src={entry.track.cover} alt="" loading="lazy" />
					{:else}
						<span class="cover cover-empty"></span>
					{/if}

					<div class="body">
						<span class="title text-90">{entry.track.title}</span>
						<p class="meta"><span>{entry.track.artist}</span></p>
					</div>

					{#if active && player.playing}
						<span class="eq" aria-hidden="true">
							<span></span><span></span><span></span>
						</span>
					{/if}

					<!-- 云端曲目没有详情页，标题不可点击；点击整行执行播放，正在播放的行同样不可点击 -->
					{#if !(active && player.playing)}
						<button
							type="button"
							class="row-hit"
							aria-label={active
								? `继续 ${entry.track.title}`
								: `播放 ${entry.track.title}`}
							onclick={() => playMetingRow(entry, index)}
						></button>
					{/if}
				</li>
			{/each}
		</ul>
	{/if}
</div>

<style>
	.music-index {
		display: flex;
		flex-direction: column;
		gap: 1rem;
	}

	.head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
	}

	/* 来源切换：两个胶囊状按钮 */
	.segmented {
		display: inline-flex;
		padding: 0.2rem;
		border-radius: 999px;
		background-color: var(--btn-regular-bg);
	}

	.segmented button {
		padding: 0.35rem 0.9rem;
		border: 0;
		border-radius: 999px;
		background: transparent;
		color: var(--content-meta);
		font-size: 0.8125rem;
		font-weight: 500;
		cursor: pointer;
		transition:
			background-color 200ms ease,
			color 200ms ease;
	}

	.segmented button[data-active="true"] {
		background-color: var(--card-bg);
		color: var(--primary);
		box-shadow: 0 1px 3px rgb(0 0 0 / 0.08);
	}

	.hint {
		margin: 0;
		color: var(--content-meta);
		font-size: 0.75rem;
	}

	.list {
		display: flex;
		flex-direction: column;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.row {
		position: relative;
		display: flex;
		align-items: center;
		gap: 0.9rem;
		padding: 0.65rem 0.25rem;
		border-radius: var(--radius-large);
		transition: background-color 160ms ease;
	}

	/* 分割线由伪元素绘制为直线：若直接给 .row 添加 border-top，边框会沿圆角弯折，
	   行与行之间在左上 / 右上角露出一段弧形，深色模式下同样可见。
	   长度取高亮圆角卡片顶边的直线段：两端各让出一个圆角半径 */
	.row + .row::before {
		content: "";
		position: absolute;
		top: 0;
		left: var(--radius-large);
		right: var(--radius-large);
		height: 1px;
		background-color: var(--line-divider);
		pointer-events: none;
	}

	/* 主题色底色分两档：悬停为较淡的一层，当前曲目为更浓的一档。
	   通过 color-mix 叠加在卡片底色上，浅色与深色模式都跟随 --primary，无需额外的深色规则。
	   顺序上当前曲目的规则位于悬停规则之后，使正在播放的行（已不可点击）
	   不会被悬停底色冲淡。 */
	.row:hover {
		background-color: color-mix(in oklab, var(--primary) 6%, transparent);
	}

	.row[data-active="true"] {
		background-color: color-mix(in oklab, var(--primary) 13%, transparent);
	}

	/* 封面仅为图片；整行的点击由 .row-hit 透明覆盖层承接 */
	.cover {
		display: block;
		width: 3.5rem;
		height: 3.5rem;
		flex-shrink: 0;
		border-radius: calc(var(--radius-large) - 2px);
		object-fit: cover;
	}

	.cover-empty {
		background: color-mix(in oklab, var(--primary) 12%, transparent);
	}

	/* 覆盖整行的播放热区：层级位于标题链接之下，因此点击标题只跳转，点击其他区域执行播放 */
	.row-hit {
		position: absolute;
		inset: 0;
		z-index: 1;
		padding: 0;
		border: 0;
		border-radius: inherit;
		background: transparent;
		cursor: pointer;
	}

	.row-hit:focus-visible {
		outline: 2px solid color-mix(in oklab, var(--primary) 60%, transparent);
		outline-offset: -2px;
	}

	/* 正在播放：右侧的跳动频谱，与导航栏播放器列表使用同一套动画。
	   右端留白与分割线对齐：行的右内边距与本元素的右外边距之和等于 --radius-large，
	   因此图标正好落在高亮圆角卡片直线段的右端 */
	.eq {
		display: flex;
		flex-shrink: 0;
		align-items: flex-end;
		gap: 2px;
		height: 0.85rem;
		margin-right: 0.75rem;
		color: var(--primary);
	}

	.eq span {
		width: 3px;
		height: 4px;
		border-radius: 2px;
		background-color: currentColor;
		animation: eq-bounce 1.2s ease-in-out infinite;
	}

	.eq span:nth-child(1) {
		animation-duration: 0.8s;
	}

	.eq span:nth-child(2) {
		animation-duration: 0.6s;
		animation-delay: 0.15s;
	}

	.eq span:nth-child(3) {
		animation-duration: 1s;
		animation-delay: 0.3s;
	}

	@keyframes eq-bounce {
		0%,
		100% {
			height: 4px;
		}
		50% {
			height: 14px;
		}
	}

	.body {
		display: flex;
		min-width: 0;
		flex: 1;
		flex-direction: column;
		gap: 0.15rem;
	}

	.title {
		align-self: flex-start;
		max-width: 100%;
		overflow: hidden;
		font-size: 1rem;
		font-weight: 600;
		text-overflow: ellipsis;
		white-space: nowrap;
		text-decoration: none;
	}

	/* 只有本地曲目的标题是链接：层级高于整行播放热区，点击标题只跳转、不播放。
	   云端曲目没有详情页，标题保持普通文本，不设置 z-index，点击会穿透到整行热区 */
	a.title {
		position: relative;
		z-index: 2;
		display: inline-flex;
		align-items: center;
		gap: 0.3rem;
	}

	/* 截断由内层文字负责：长标题仅截断文字，右侧箭头位置保持不变 */
	a.title .title-text {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	/* 「进入单曲页」的提示箭头：默认使用比标题略浅的深灰，保持提示层级而非正文强度；
	   悬停或键盘聚焦到标题时切换为主题色，并向右微移，表示前进方向 */
	a.title .title-arrow {
		flex-shrink: 0;
		width: 0.875rem;
		height: 0.875rem;
		fill: none;
		stroke: currentColor;
		stroke-width: 1.75;
		stroke-linecap: round;
		stroke-linejoin: round;
		color: rgba(0, 0, 0, 0.8);
		transition:
			color 150ms ease,
			transform 150ms ease;
	}

	/* 深色模式的对称处理：使用压暗的白色，比标题退一档 */
	:global(.dark) a.title .title-arrow {
		color: rgba(255, 255, 255, 0.72);
	}

	a.title:hover,
	a.title:focus-visible {
		color: var(--primary);
	}

	a.title:hover .title-arrow,
	a.title:focus-visible .title-arrow {
		color: var(--primary);
		transform: translateX(2px);
	}

	@media (prefers-reduced-motion: reduce) {
		a.title .title-arrow {
			transition: color 150ms ease;
		}

		a.title:hover .title-arrow,
		a.title:focus-visible .title-arrow {
			transform: none;
		}
	}

	/* 元数据一行：artist · 年份 · 时长 · BPM，行尾跟随分类标签。
	   不采用 flex 排列，使文字自然换行，窄屏下允许折成两行以保留全部信息 */
	.meta {
		margin: 0;
		color: var(--content-meta);
		font-size: 0.75rem;
		line-height: 1.5;
	}

	/* 分类标签：行尾的归属标记，沿用原有标签的淡主题色底色。
	   对齐使用默认的 vertical-align: baseline：inline-flex 的基线取自第一个
	   flex 项，使标签内的文字与元数据文字落在同一条基线上；使用 middle
	   （按盒子中线对齐）时标签盒会比文字略低，显得未对齐 */
	.meta-tag {
		display: inline-flex;
		align-items: center;
		margin-left: 0.35rem;
		padding: 0.05rem 0.45rem;
		border-radius: 999px;
		background: color-mix(in oklab, var(--primary) 12%, transparent);
		color: var(--content-meta);
		font-size: 0.6875rem;
		line-height: 1.35;
	}
</style>
