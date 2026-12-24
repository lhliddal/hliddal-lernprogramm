"use client";

import type { ReactNode, Ref } from "react";
import { NetworkIcon } from "lucide-react";

export function ComposerSetup({ setup }: { setup?: ReactNode }) {
	if (!setup) return null;
	return <div data-testid="composer-actions" className="pointer-events-auto mb-2 flex justify-center">{setup}</div>;
}

export function NodePickerControl({ count, onOpen, onClear, disabled, triggerRef }: {
	count: number;
	onOpen?: () => void;
	onClear?: () => void;
	disabled?: boolean;
	triggerRef?: Ref<HTMLButtonElement>;
}) {
	return (
		<div className="flex items-center gap-0.5">
			<button title="Knoten aus dem Wissensgraphen für diese Sitzung auswählen"
				type="button"
				data-testid="practice-props-chip"
				ref={triggerRef}
				disabled={disabled}
				onClick={onOpen}
				className={`flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2 font-sans text-sm transition-colors hover:bg-accent hover:text-foreground ${count ? "font-medium text-foreground" : "text-foreground/75"}`}
			>
				<NetworkIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />
				{count > 0 ? `${count} Knoten ausgewählt` : "Knoten wählen"}
			</button>
			{count > 0 && (
				<button title="Ausgewählte Knoten aus diesem Entwurf entfernen"
					type="button"
					data-testid="practice-props-clear"
					disabled={disabled}
					onClick={onClear}
					className="danger-action cursor-pointer rounded-lg px-2 py-1 font-sans text-sm transition-colors"
				>
					Aufheben
				</button>
			)}
		</div>
	);
}
