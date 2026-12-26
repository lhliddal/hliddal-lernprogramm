"use client";

import { useRef, useState } from "react";
import { ChevronDownIcon } from "lucide-react";
import { ANTIGRAVITY_PROVIDER, type ChatSettings, type ModelCatalogEntry } from "@/src/core";
import { MODEL_CATALOG_LOAD_ERROR, useModelCatalog } from "./model-catalog";
import { ModelMenuList, ThinkingMenuList, thinkingLabel } from "./settings/model-menu";
import { defaultOrderLevel } from "./thinking-default";
import { Button } from "./ui/button";

export function GraphModelPicker({ task, model, onModelChange, thinkingLevel, onThinkingChange, disabled }: {
	task: "review" | "import";
	model?: ModelCatalogEntry;
	onModelChange: (model: ModelCatalogEntry | undefined) => void;
	thinkingLevel: ChatSettings["thinkingLevel"];
	onThinkingChange: (level: ChatSettings["thinkingLevel"]) => void;
	disabled: boolean;
}) {
	const [menu, setMenu] = useState<"model" | "thinking">();
	const trigger = useRef<HTMLButtonElement>(null);
	const thinkingTrigger = useRef<HTMLButtonElement>(null);
	const { catalog, failed, refresh } = useModelCatalog();
	const pins = catalog?.rolePins;
	const separate = task === "import" && (pins?.extractor?.model.id !== pins?.auditor?.model.id ||
		pins?.extractor?.model.provider !== pins?.auditor?.model.provider || pins?.extractor?.thinkingLevel !== pins?.auditor?.thinkingLevel);
	const standard = separate ? undefined : pins?.auditor;
	const selected = model ?? standard?.model;
	const models = catalog?.models.filter(entry => entry.provider !== ANTIGRAVITY_PROVIDER);
	const defaultModel = models?.find(entry => entry.provider === standard?.model.provider && entry.id === standard.model.id);
	const defaultName = defaultModel?.name ?? standard?.model.id;
	const supportedLevels = (model ?? defaultModel)?.supportedLevels ?? [];
	const automatic = (!model ? standard?.thinkingLevel : undefined) ?? defaultOrderLevel(supportedLevels);
	const choose = (entry?: ModelCatalogEntry) => {
		onModelChange(entry);
		if (thinkingLevel && !(entry ?? defaultModel)?.supportedLevels.includes(thinkingLevel)) onThinkingChange(undefined);
		setMenu(undefined);
		trigger.current?.focus();
	};
	const chooseThinking = (level?: ChatSettings["thinkingLevel"]) => {
		onThinkingChange(level);
		setMenu(undefined);
		thinkingTrigger.current?.focus();
	};

	const review = task === "review";
	return <div className={review ? "grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]" : "space-y-2 border-t pt-3"}>
		<div className={review ? "flex min-w-0 flex-col gap-1.5 text-xs" : "flex flex-wrap items-center justify-between gap-2"}>
			<span className="font-medium">{review ? "Modell" : "Modell für diesen Import"}</span>
			<Button ref={trigger} size="sm" variant="outline" className={review ? "justify-between text-xs" : undefined} aria-expanded={menu === "model"} disabled={disabled}
				onClick={() => setMenu(menu === "model" ? undefined : "model")}>
				<span className={review ? "truncate" : "max-w-56 truncate"}>{model?.name ?? (separate ? "Standard je Rolle" : defaultName ? `Standard · ${defaultName}` : "Modell auswählen")}</span>
				<ChevronDownIcon />
			</Button>
		</div>
		{menu === "model" && <fieldset disabled={disabled} className="order-last col-span-full min-w-0 rounded-lg border bg-card p-2 text-xs">
			{model && <Button size="xs" variant="ghost" className="mb-1" onClick={() => choose()}>Standardmodell verwenden</Button>}
			{failed && <p className="px-2 py-1 text-destructive">
				{MODEL_CATALOG_LOAD_ERROR} <button type="button" className="underline" onClick={refresh}>Neu laden</button>
			</p>}
			{(models || !failed) && <ModelMenuList models={models} effectiveId={selected?.id} effectiveProvider={selected?.provider}
				onPick={choose} />}
		</fieldset>}
		{supportedLevels.length > 1 && <>
			<div className={review ? "flex min-w-0 flex-col gap-1.5 text-xs" : "flex items-center justify-between gap-2"}>
				<span className="font-medium">Denkstufe</span>
				<Button ref={thinkingTrigger} size="sm" variant="outline" className={review ? "justify-between text-xs" : undefined} aria-expanded={menu === "thinking"} disabled={disabled}
					onClick={() => setMenu(menu === "thinking" ? undefined : "thinking")}>
					{thinkingLevel ? thinkingLabel(thinkingLevel) : `Standard · ${thinkingLabel(automatic)}`}
					<ChevronDownIcon />
				</Button>
			</div>
			{menu === "thinking" && <fieldset disabled={disabled} className="col-span-full flex min-w-0 flex-col rounded-lg border bg-card p-2 text-xs">
				{thinkingLevel && <Button size="xs" variant="ghost" className="mb-1 self-start" onClick={() => chooseThinking()}>Standardstufe verwenden</Button>}
				<ThinkingMenuList levels={supportedLevels} effectiveLevel={thinkingLevel ?? automatic}
					onPick={level => chooseThinking(supportedLevels.find(supported => supported === level))} />
			</fieldset>}
		</>}
	</div>;
}
