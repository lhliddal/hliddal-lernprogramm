/** Learning context isolation is persisted on the chat at creation. Legacy
 * records without the flag retain the original native behaviour. This is an
 * application context boundary, not a sandbox for trusted plugin code. */
export function isLearningIsolated(record: { learningIsolated?: boolean }): boolean {
	return record.learningIsolated === true;
}

export function canShareLearning(record: { learningIsolated?: boolean } | null | undefined): boolean {
	return !!record && !isLearningIsolated(record);
}

/** Use at each admission and commit boundary. Missing records fail closed. */
export function learningShareAllowed(chatId: string, getChat: (id: string) => { learningIsolated?: boolean } | null): boolean {
	return canShareLearning(getChat(chatId));
}
