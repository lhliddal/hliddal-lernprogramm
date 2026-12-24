"use client";

import type { ComponentProps } from "react";

/** The core and controlled plugin pickers share the very same trigger renderer. */
export function ModelPickerPill({ children, ...props }: ComponentProps<"button">) {
	return <button type="button" {...props}
		className="flex items-center gap-1.5 rounded-lg px-2 py-1 font-sans text-sm transition-colors hover:bg-muted aria-expanded:bg-muted">
		<span className="text-foreground/80">{children}</span>
		<span aria-hidden className="text-xs text-muted-foreground">▾</span>
	</button>;
}
