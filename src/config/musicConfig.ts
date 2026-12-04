import type { MusicPlayerConfig } from "../types/musicConfig";

// 音乐播放器配置
export const musicPlayerConfig: MusicPlayerConfig = {
	// 是否在导航栏显示音乐播放器入口
	showInNavbar: true,

	// 是否在侧边栏显示音乐播放器组件
	showInSidebar: true,

	// 曲目来源没有开关：本地 collection 优先，一首都没有时才回退到下方的网易云歌单
	// （判定点在 MusicManager 的 init 中，不在此处）。

	// 默认音量 (0-1)
	volume: 0.7,

	// 播放模式：'list'=列表循环, 'one'=单曲循环, 'random'=随机播放
	playMode: "list",

	// 是否启用歌词
	showLyrics: true,

	// 媒体会话：在 Windows 音量弹窗 / Edge 媒体控制中心 / 手机锁屏中显示歌名、歌手与封面，
	// 并接管系统播放控制（播放 / 暂停、上下一首、进度拖动）。本地曲目与网易云曲目均生效。
	mediaSession: {
		enable: true,
		// 系统媒体卡的 album 行：写入站点名，用于区分正在播放的来源站点
		album: "Solidephile",
		// 封面缺失或加载失败时使用的图片（方形 PNG，置于 public 下）
		fallbackArtwork: "/assets/images/music-artwork.png",
	},

	// Meting API 配置
	meting: {
		// Meting API 地址
		// 默认使用官方 API，也可以使用自定义 API
		api: "https://api.i-meto.com/meting/api?server=:server&type=:type&id=:id&r=:r",
		// 音乐平台：netease=网易云音乐, tencent=QQ音乐, kugou=酷狗音乐, xiami=虾米音乐, baidu=百度音乐
		server: "netease",
		// 类型：song=单曲, playlist=歌单, album=专辑, search=搜索, artist=艺术家
		type: "playlist",
		// 歌单/专辑/单曲 ID 或搜索关键词
		id: "6919427356",
		// 认证 token（可选）
		auth: "",
		// 备用 API 配置（当主 API 失败时使用）
		fallbackApis: [
			"https://api.injahow.cn/meting/?server=:server&type=:type&id=:id",
			"https://api.moeyao.cn/meting/?server=:server&type=:type&id=:id",
		],
	},
};
