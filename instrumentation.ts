/** Plugins use the documented per-server initialization hook. A plugin failure
 * must not prevent access to existing learning data or teaching/practice. */
export async function register() {
	if (process.env.NEXT_RUNTIME === "nodejs") {
		// Node's 250 ms per-address default abandons slow IPv4 connects on DNS64 networks with no IPv6 route.
		(await import("node:net")).setDefaultAutoSelectFamilyAttemptTimeout(2000);
		const { initializeModelCatalog } = await import("./src/server/remote-model-catalog.ts");
		initializeModelCatalog();
		const { initializePlugins } = await import("./src/server/plugins.ts");
		try { await initializePlugins(); }
		catch (error) { console.error("[plugins] Initialization failed; plugin management will report the error:", error); }

		if (process.env.NODE_ENV === "development" && process.env.NEXT_PUBLIC_LH_GRAPH_PREVIEW === "1") {
			const { followGraph } = await import("./src/server/graph-preview.ts");
			followGraph();
		}

		// Keep Node-only imports directly in the runtime branch for Turbopack.
		const { schedulePendingExtraction } = await import("./src/server/pending-extraction.ts");
		if (process.env.NODE_ENV !== "test") {
			const { initializeGraphLayout } = await import("./src/server/commit-positions.ts");
			try { await initializeGraphLayout(); }
			catch (error) { console.warn("[graph] Could not initialize the map layout:", error); }
			schedulePendingExtraction();
		}
	}
}
