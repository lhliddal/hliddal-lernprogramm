"use client";

import { useCallback, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { findCurrentSurfaceBoundary } from "./plugin-surface-targets";
import type { RightPanelState } from "./right-panel-state";

const noop = () => () => {};
const empty = () => undefined;

// The page owns width, tabs, visibility, motion and focus restoration.
export function useGraphPanel(title: string) {
	const id = useId();
	const [mount, setMount] = useState<{ panel?: RightPanelState; slot?: HTMLElement; opener: HTMLElement | null }>();
	const panel = mount?.panel;
	const snapshot = useSyncExternalStore(panel?.subscribe ?? noop, panel?.getSnapshot ?? empty, empty);
	const root = useRef<HTMLDivElement>(null);
	const close = useCallback(() => setMount(undefined), []);
	const open = () => {
		if (mount) { panel?.revealEntry(id, true); return; }
		const target = findCurrentSurfaceBoundary(document)?.rightPanel;
		const slot = target?.region.querySelector<HTMLElement>("[data-right-panel-mounts]") ?? undefined;
		setMount({ panel: target, slot, opener: document.activeElement as HTMLElement | null });
	};
	const initialTitle = useRef(title);
	initialTitle.current = title;
	useLayoutEffect(() => {
		if (!panel || !mount || !root.current) return;
		panel.add({ id, title: initialTitle.current, root: root.current, opener: mount.opener, close }, true);
		if (!panel.getSnapshot().visible) panel.show();
		return () => panel.remove(id);
	}, [id, panel, mount, close]);
	useLayoutEffect(() => { panel?.update(id, title); }, [panel, id, title]);

	const render = (content: ReactNode) => {
		if (!mount) return null;
		const body = <div ref={root} tabIndex={-1} data-right-panel-entry="" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto text-sm">{content}</div>;
		return mount.slot ? createPortal(body, mount.slot) : body;
	};
	return { open, close, render, active: !!mount && (!snapshot || (snapshot.visible && snapshot.active === id)) };
}
