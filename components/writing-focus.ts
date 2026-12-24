"use client";

import { isInteractionElementVisible } from "./interaction-layers";
import { focusPathInput } from "./path-input";

const previous = new WeakMap<Document, HTMLElement>();

export function rememberWritingField(field: HTMLElement) {
	previous.set(field.ownerDocument, field);
}

/** Hidden cards stay mounted to preserve work. Never use them as insertion targets. */
export function writingFields(scope: ParentNode): HTMLElement[] {
	return Array.from(scope.querySelectorAll<HTMLElement>(
		'[data-testid="reading-thinking-field"] [data-file-path-input], [data-attachment-composer] [data-file-path-input], [data-file-path-default]',
	)).filter(isInteractionElementVisible);
}

export function writingField(scope: HTMLElement) {
	const fields = writingFields(scope);
	const last = previous.get(scope.ownerDocument);
	return fields.find(field => field === scope.ownerDocument.activeElement)
		?? fields.find(field => field === last)
		?? fields[0];
}

/** Capture the owner before the button or menu disappears. Never steal focus
 * from a newer editing surface or a newly opened dialog. */
export function restoreWritingFocus(control: HTMLElement | null) {
	const frame = control?.closest<HTMLElement>("[data-page-frame]") ?? control?.closest<HTMLElement>("[data-attachment-composer]");
	if (!frame) return;
	const doc = frame.ownerDocument;
	const before = doc.activeElement;
	requestAnimationFrame(() => {
		if (!frame.isConnected || (doc.activeElement !== before && doc.activeElement !== doc.body)) return;
		if (doc.activeElement?.closest('[role="dialog"], [data-lh-menu], [data-testid="side-thread"]')) return;
		const field = writingField(frame);
		if (field && field !== doc.activeElement) focusPathInput(field);
	});
}
