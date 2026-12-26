"use client";

import { useState, useEffect } from "react";
import {
	ARROW_LENGTH_LADDER, CLUSTER_LABEL_SIZE_LADDER, DEFAULT_RENDER_SETTINGS, EDGE_WIDTH_LADDER,
	LABEL_SIZE_LADDER, LABEL_ZOOM_LADDER, NODE_SIZE_LADDER, REGION_BLUR_LADDER,
	REGION_DILATION_LADDER, REGION_EDGE_ALPHA_LADDER, fromLadderPosition, labelZoomDisplay,
	sanitizeRenderSettings, toLadderPosition, type GraphRenderSettings,
} from "@/src/core";
import { SettingsRow, SettingsSlider, Toggle } from "./controls";

const endpoint = "/api/graph/render-settings";
const changed = "lh:graph-display";
let unsaved: GraphRenderSettings | undefined;
let pending: ReturnType<typeof setTimeout> | undefined;
let saving = Promise.resolve();

// Both surfaces read the same persisted settings. A late GET cannot replace a live edit.
export function useGraphDisplay() {
	const [settings, setSettings] = useState<GraphRenderSettings | undefined>(unsaved);
	const [failed, setFailed] = useState(false);
	useEffect(() => {
		const controller = new AbortController();
		const receive = (event: Event) => {
			controller.abort();
			setSettings((event as CustomEvent<GraphRenderSettings>).detail);
		};
		window.addEventListener(changed, receive);
		if (!unsaved) void fetch(endpoint, { signal: controller.signal }).then(async response => {
			if (!response.ok) throw new Error();
			const raw = await response.json();
			if (!controller.signal.aborted) setSettings(raw ? sanitizeRenderSettings(raw) : DEFAULT_RENDER_SETTINGS);
		}).catch(() => { if (!controller.signal.aborted) setFailed(true); });
		return () => { controller.abort(); window.removeEventListener(changed, receive); };
	}, []);
	return { settings, failed };
}

function save(settings: GraphRenderSettings) {
	unsaved = settings;
	window.dispatchEvent(new CustomEvent(changed, { detail: settings }));
	clearTimeout(pending);
	// Closing Settings must not cancel the last edit. Keep writes in order.
	pending = setTimeout(() => {
		saving = saving.then(async () => {
			const response = await fetch(endpoint, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(settings) });
			if (!response.ok) throw new Error(response.statusText);
			if (unsaved === settings) unsaved = undefined;
		}).catch(error => console.error("Graphdarstellung konnte nicht gespeichert werden", error));
	}, 400);
}

export function GraphDisplay() {
	const { settings, failed } = useGraphDisplay();
	if (!settings) return <p className="text-xs text-muted-foreground">{failed ? "Graphdarstellung konnte nicht geladen werden." : "Darstellung wird geladen…"}</p>;
	const { regions } = settings;
	return <>
		<h3 className="pt-5 font-semibold">Darstellung</h3>
		{([
			["nodeSize", "Knotengrösse", NODE_SIZE_LADDER],
			["edgeWidth", "Linienbreite", EDGE_WIDTH_LADDER],
			["arrowLength", "Hinweispfeile am Kartenrand", ARROW_LENGTH_LADDER],
			["labelSize", "Schriftgrösse", LABEL_SIZE_LADDER],
			["labelZoom", "Zoomschwelle für Knotennamen", LABEL_ZOOM_LADDER],
		] as const).map(([key, label, ladder]) =>
			<Scale key={key} label={label} ladder={ladder} value={settings[key]} display={key === "labelZoom" ? labelZoomDisplay(settings[key]) : undefined}
				change={value => save({ ...settings, [key]: value })} />)}
		<SettingsRow label="Gruppennamen">
			<Toggle label="Gruppennamen" checked={settings.clusterLabels} onChange={clusterLabels => save({ ...settings, clusterLabels })} />
		</SettingsRow>
		{settings.clusterLabels && <Scale label="Schriftgrösse der Gruppennamen" ladder={CLUSTER_LABEL_SIZE_LADDER} value={settings.clusterLabelSize}
			change={clusterLabelSize => save({ ...settings, clusterLabelSize })} />}
		<SettingsRow label="Hintergrundfarben">
			<Toggle label="Hintergrundfarben" checked={regions.enabled} onChange={enabled => save({ ...settings, regions: { ...regions, enabled } })} />
		</SettingsRow>
		{regions.enabled && ([
			["dilation", "Ausdehnung", REGION_DILATION_LADDER],
			["blur", "Weichzeichnung", REGION_BLUR_LADDER],
			["edgeAlpha", "Deckkraft der Flächen", REGION_EDGE_ALPHA_LADDER],
		] as const).map(([key, label, ladder]) =>
			<Scale key={key} label={label} ladder={ladder} value={regions[key]} change={value => save({ ...settings, regions: { ...regions, [key]: value } })} />)}
	</>;
}

function Scale({ label, ladder, value, display, change }: {
	label: string; ladder: readonly number[]; value: number; display?: string; change: (value: number) => void;
}) {
	return <SettingsRow label={label}>
		<div className="w-36"><SettingsSlider label={label} showLabel={false} min={0} max={100} step={10}
			value={toLadderPosition(value, ladder)} display={display ?? String(value)}
			onChange={position => change(fromLadderPosition(position, ladder))} /></div>
	</SettingsRow>;
}
