/**
 * 通用的滚动补间，当前用于歌词自动居中
 *
 * 不使用原生 `scrollTo({ behavior: "smooth" })`：其时长为固定值且与距离无关，
 * 缓动曲线也偏硬，切换行时动画显得突兀。此处按距离计算时长并使用 easeInOutCubic，
 * 并且新目标总是从当前位置继续动画，中途再次触发不会硬切。
 *
 * 与 `scroll-utils.ts` 的职责区分：后者负责页面级的回到顶部与锚点跳转，
 * 此处只负责将一个容器平滑滚动到指定位置。
 *
 * 导航栏旧播放器的歌词滚动是 is:inline 脚本，无法 import，因此在
 * `MusicPlayerView.astro` 中有一份等价实现，修改此处常数时需同步修改该实现。
 */

/** 最短时长（ms）*/
const MIN_MS = 560;
/** 最长时长（ms）*/
const MAX_MS = 1200;
/** 每多滚一像素增加的时长 */
const MS_PER_PX = 1;

/** 记录每个元素正在运行的 rAF，用于在重新触发时取消上一段动画 */
const running = new WeakMap<HTMLElement, number>();

/**
 * 计算这次滚动所需的时间（毫秒）。
 *
 * 单独导出供行缩放使用：CSS 的 transform 过渡读取同一时长，
 * 滚动到位时缩放同时结束。系统开启「减少动态效果」时返回可直接跳转的结果。
 */
export function scrollTweenDuration(delta: number): number {
	// SSR / 构建期没有 window：返回 0 表示「直接跳转」，调用方不需要额外分支
	if (typeof window === "undefined" || !window.matchMedia) return 0;

	if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return 0;

	return Math.min(MAX_MS, MIN_MS + Math.abs(delta) * MS_PER_PX);
}

/** 取消某个元素正在进行的补间，组件销毁时调用；没有进行中的补间时不执行操作 */
export function cancelScrollTop(element: HTMLElement): void {
	const frame = running.get(element);
	if (!frame) return;

	cancelAnimationFrame(frame);
	running.delete(element);
}

/**
 * 将元素的滚动位置补间到 `top`。
 * 重复调用会取消上一段动画，并从当前 `scrollTop` 继续滚动。
 */
export function animateScrollTop(element: HTMLElement, top: number): void {
	cancelScrollTop(element);

	const from = element.scrollTop;
	const delta = top - from;
	if (Math.abs(delta) < 1) {
		// 差值不足一像素时直接对齐：只取消不赋值会把位置留在中途
		element.scrollTop = top;
		return;
	}

	// 系统开启「减少动态效果」时直接跳转
	const duration = scrollTweenDuration(delta);
	if (duration === 0) {
		element.scrollTop = top;
		return;
	}

	const start = performance.now();
	const step = (now: number): void => {
		const t = Math.min(1, (now - start) / duration);
		// easeInOutCubic：起步与收尾慢、中段快
		const eased = t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
		element.scrollTop = from + delta * eased;

		if (t < 1) running.set(element, requestAnimationFrame(step));
		else running.delete(element);
	};

	running.set(element, requestAnimationFrame(step));
}
