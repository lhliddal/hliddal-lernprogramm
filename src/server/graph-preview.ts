import { mkdirSync, readFileSync, realpathSync, statSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { PATHS } from "../../config.ts";
import { emit } from "../core/events.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";

const support = join(homedir(), "Library/Application Support");
const source = join(support, "Hliddal Lernprogramm/data");
const preview = join(support, "Hliddal Lernprogramm-dev/graph-preview/data");
const files = [
	"subjects.json", ...["nodes.jsonl", "chains.jsonl", "relations.jsonl", "sessions.jsonl", "coverage.jsonl",
		"format.json", "reviews.json", "sources.json", "source-organization.json", "positions.json"]
		.map(name => "graph/" + name),
];

// Read only graph attribution. Never expose a chat record to the preview client.
export function previewSession(id: string) {
	if (!/^chat_[a-zA-Z0-9_-]+$/.test(id)) return null;
	try {
		const { title, titlePending, hybrid } = JSON.parse(readFileSync(join(source, "chats", id + ".json"), "utf8"));
		return { title, titlePending, hybrid: { subject: hybrid?.subject } };
	} catch { return null; }
}

// The installed app owns graph content. Local render settings and credentials stay separate.
export function followGraph() {
	if (PATHS.data !== preview) throw new Error("Unexpected graph preview directory");
	mkdirSync(PATHS.graph, { recursive: true });
	if (realpathSync(PATHS.graph) !== join(realpathSync(support), "Hliddal Lernprogramm-dev/graph-preview/data/graph"))
		throw new Error("Graph preview must use its own directory");

	const modified = (file: string) => statSync(join(source, file), { throwIfNoEntry: false })?.ctimeMs;
	const stamp = () => files.map(modified).join("|");
	let previous = "";
	function update() {
		if (!statSync(join(source, "graph"), { throwIfNoEntry: false })?.isDirectory()) return false;
		const revision = stamp();
		if (previous === revision) return false;
		const records = files.map(file => {
			const path = join(source, file);
			if (!statSync(path, { throwIfNoEntry: false })) return null;
			const text = readFileSync(path, "utf8");
			if (file.endsWith(".jsonl")) {
				for (const line of text.split("\n")) if (line.trim()) JSON.parse(line);
			} else JSON.parse(text);
			return text;
		});
		if (revision !== stamp()) return false;
		for (const [index, file] of files.entries()) {
			const path = join(preview, file);
			const text = records[index];
			if (text === undefined) continue;
			if (text !== null) writeFileAtomicSync(path, text, { mode: 0o600 });
			else if (statSync(path, { throwIfNoEntry: false })) unlinkSync(path);
		}
		previous = revision;
		return true;
	}
	update();
	let chats = modified("chats");
	setInterval(() => {
		try {
			const next = modified("chats");
			if (update() || next !== chats) emit("sources-changed", {});
			chats = next;
		} catch (error) { console.warn("[graph preview] Refresh failed", error); }
	}, 2500).unref();
}
