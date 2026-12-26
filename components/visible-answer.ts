import { useCallback, useLayoutEffect, useRef } from "react";
import type { LhViewMessage } from "@/src/core";

function hasVisibleText(entry: IntersectionObserverEntry): boolean {
	const root = entry.target;
	if (!entry.isIntersecting || root.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) === false) return false;
	const { intersectionRect: clip } = entry;
	if (clip.width <= 0 || clip.height <= 0) return false;
	const range = document.createRange();
	const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		if (!node.textContent?.trim() || node.parentElement?.closest(".katex-mathml")) continue;
		range.selectNodeContents(node);
		for (const box of range.getClientRects()) {
			const left = Math.max(box.left, clip.left), right = Math.min(box.right, clip.right);
			const top = Math.max(box.top, clip.top), bottom = Math.min(box.bottom, clip.bottom);
			if (left >= right || top >= bottom) continue;
			if (root.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2))) return true;
		}
	}
	return false;
}

/** Observe actual Markdown content in the committed transcript. An input
 * snapshot, collapsed references summary, or offscreen node is no sample. */
export function useVisibleAnswer(
	messages: readonly LhViewMessage[],
	turnId: string | undefined,
	report: (turnId: string, sourceId: string, visibleAt: number) => void,
) {
	const passages = useRef(new Set<HTMLDivElement>());
	const observePassage = useCallback((node: HTMLDivElement | null) => {
		if (!node) return;
		passages.current.add(node);
		return () => { passages.current.delete(node); };
	}, []);
	useLayoutEffect(() => {
		if (!turnId || !passages.current.size || typeof IntersectionObserver === "undefined") return;
		const observer = new IntersectionObserver(entries => {
			for (const entry of entries) {
				if (!entry.target.isConnected || !hasVisibleText(entry)) continue;
				const sourceId = entry.target.closest<HTMLElement>("[data-source-message-id]")?.dataset.sourceMessageId;
				if (!sourceId) continue;
				observer.disconnect();
				report(turnId, sourceId, entry.time);
				break;
			}
		});
		for (const passage of passages.current) {
			for (const prose of passage.querySelectorAll(".lh-prose")) observer.observe(prose);
		}
		return () => {
			observer.disconnect();
			observer.takeRecords();
		};
	}, [messages, turnId, report]);
	return observePassage;
}
