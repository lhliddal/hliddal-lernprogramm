import React from "react";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SessionRow, timeAgo, RenameRow } from "../components/sidebar.tsx";
import type { ChatListItem } from "../src/core/index.ts";
import { DeleteSessionBody, DeleteSessionDialog, TRACES_COPY } from "../components/delete-session-dialog.tsx";
import { NewFolderRow, SidebarFolderRow, SidebarFolderRule, sidebarFolderBox, sidebarRail, sidebarRowBox, sidebarRuleInset } from "../components/sidebar-folders.tsx";

/**
 * Session-row render tests — the picker's status language (owner,
 * minimal-color round): ONE indicator, the braille spinner, present ONLY
 * while a teach turn is in flight; every other state (idle, question
 * pending) renders nothing — phases only advance, so phase-as-signal was
 * decoration, and question-pending is the dominant RESTING state (the
 * meta line's text carries it). Pure function of the list item, so SSR of
 * <SessionRow> pins every visible state. Same tsx classic-JSX shim as
 * render-cards.test.tsx.
 */

(globalThis as Record<string, unknown>).React = React;

function item(overrides: Partial<ChatListItem>): ChatListItem {
	return {
		id: "c1",
		title: "Test session",
		kind: "teach",
		createdAt: "2026-01-01T00:00:00.000Z",
		updatedAt: "2026-01-02T00:00:00.000Z",
		messageCount: 4,
		phase: "probe",
		pendingQuestion: false,
		pendingProblem: false,
		busy: false,
		compacting: false,
		...overrides,
	};
}

function render(chat: ChatListItem, active = false) {
	return renderToStaticMarkup(<SessionRow chat={chat} active={active} onOpen={() => {}} />);
}

describe("SessionRow", () => {
	it("no phase strips, no phase colors — the retired decoration", () => {
		const html = render(item({ phase: "teach" }));
		assert.ok(!html.includes("phase-strip"), "strip removed by design (too busy)");
		assert.ok(!html.includes("bg-phase-"), "phase fills are retired app-wide");
		assert.ok(!html.includes("border-phase-"), "phase rings are retired app-wide");
	});

	it("compact rows use monospace, hide metadata and preserve the practice icon and spinner", () => {
		const chat = item({ kind: "practice", pendingQuestion: true, busy: true });
		const html = renderToStaticMarkup(<SessionRow chat={chat} active={false} compact onOpen={() => {}} />);
		assert.match(html, /\bh-8\b/);
		assert.match(html, /\bfont-ui\b[^>]*>Test session/);
		assert.match(html, /hover:bg-accent/);
		assert.doesNotMatch(html, /transition-colors|duration-\d/);
		assert.doesNotMatch(html, /Wartet auf Eingabe|2026-01-02|session-dot/);
		assert.match(html, /braille-spinner/);
		assert.match(html, /aria-label="Übungssitzung"/);
	});

	it("idle session: NO indicator — absence is the state", () => {
		for (const phase of ["probe", "plan", "teach"] as const) {
			const html = render(item({ phase }));
			assert.ok(!html.includes("session-dot"), "no dots — the status language is spinner-only");
			assert.ok(!html.includes("braille-spinner"), "idle never shows the spinner");
		}
	});

	it("a pending question renders NO indicator — resting state, carried by the meta text", () => {
		const html = render(item({ phase: "teach", pendingQuestion: true }));
		assert.ok(!html.includes("session-dot"), "no dots");
		assert.ok(!html.includes("braille-spinner"), "motion is reserved for working");
		assert.ok(html.includes("Wartet auf Eingabe"), "the meta line's text");
		assert.ok(!html.includes("Waiting for your answer"), "old wording is gone");
	});

	it("a working session (turn in flight) renders the braille spinner — the ONLY indicator", () => {
		const html = render(item({ phase: "plan", busy: true }));
		assert.ok(html.includes('data-testid="braille-spinner"'), "the spinner");
		assert.ok(html.includes("braille-frame"), "CSS-animated frames");
		assert.ok((html.match(/class="braille-frame"/g) ?? []).length === 10, "all ten frames");
		assert.ok(html.includes('data-frame="0"'), "frame 0 leads (static fallback)");
		assert.ok(html.includes("In Arbeit"), "accessible label");
		assert.ok(!html.includes("bg-attention"), "no colored state fill — monochrome by design");
	});

	it("busy does not double-signal background agents (that is the sidebar section's channel)", () => {
		// The narrowing lives in the API route (busy = isTurnRunning only);
		// the row itself just renders busy faithfully. Pinned here so the
		// contract can't silently re-widen: an extraction-only "working"
		// row would be a double signal.
		const html = render(item({ busy: true, pendingQuestion: false }));
		assert.ok(html.includes("In Arbeit"), "the spinner's label names the turn, not agents");
	});

	it("the meta line: state replaces the count when the state is the useful fact", () => {
		// Local noon: timeAgo renders the local date, so a fixed UTC instant
		// lands on 2026-01-01 west of UTC.
		const awaiting = render(item({ pendingQuestion: true, updatedAt: new Date(2026, 0, 2, 12).toISOString() }));
		assert.ok(awaiting.includes("Wartet auf Eingabe · 2026-01-02"), "awaiting meta keeps the existing date");
		assert.ok(!awaiting.includes("messages"), "count yields to the state");
		assert.ok(!awaiting.includes("braille-spinner"), "…and the spinner stays off");

		const working = render(item({ busy: true }));
		assert.ok(working.includes("In Arbeit…"), "working meta");

		// Owner, typography round 5: the message count is dropped — it
		// informed no decision. Idle meta is just how long ago.
		const idle = render(item({ title: "Partial derivatives", messageCount: 7 }));
		assert.ok(idle.includes("Partial derivatives"));
		assert.ok(!idle.includes("messages"), "the count is gone (flip-flop: one line in sessionMeta)");
		assert.match(idle, /\d{4}-\d{2}-\d{2}/, "idle shows the ISO date");
	});

	it("pending questions use the same wording for teach and practice with recent and old dates", () => {
		for (const kind of ["teach", "practice"] as const) {
			for (const updatedAt of [new Date().toISOString(), "2025-06-02T12:00:00.000Z"]) {
				const html = render(item({ kind, pendingQuestion: true, updatedAt }));
				assert.ok(html.includes(`Wartet auf Eingabe · ${timeAgo(updatedAt)}`));
				assert.ok(!html.includes("Waiting for your answer"));
			}
		}
	});

	it("compacting retains priority over pending input", () => {
		const html = render(item({ compacting: true, pendingQuestion: true }));
		assert.match(html, /Kontext wird gekürzt ·/);
		assert.doesNotMatch(html, /Wartet auf Eingabe/);
	});

	it("active row is visually marked by the background alone (owner, round 5: no weight change)", () => {
		const html = render(item({}), true);
		assert.ok(html.includes("bg-accent"), "active background");
		assert.ok(!html.includes("font-medium"), "weight is not a second channel doing the same job");
	});
});

describe("timeAgo", () => {
	const now = new Date("2026-01-02T12:00:00.000Z");

	it("just now / minutes / hours / days, then the ISO date (owner, round 5)", () => {
		assert.equal(timeAgo("2026-01-02T11:59:30.000Z", now), "gerade eben");
		assert.equal(timeAgo("2026-01-02T11:55:00.000Z", now), "vor 5 Min.");
		assert.equal(timeAgo("2026-01-02T09:00:00.000Z", now), "vor 3 Std.");
		assert.equal(timeAgo("2025-12-31T12:00:00.000Z", now), "vor 2 Tg.");
		// Local noon, so the local date is 2025-06-02 in every time zone.
		const old = new Date(2025, 5, 2, 12).toISOString();
		assert.equal(timeAgo(old, now), "2025-06-02", "beyond a week: ISO — unambiguous, sortable");
	});

	it("negative drift (clock skew) reads as just now, never a future date", () => {
		assert.equal(timeAgo("2026-01-02T12:01:00.000Z", now), "gerade eben");
	});
});

describe("SessionRow practice badge (practice sessions, 2026-10-04)", () => {
	it("a practice row carries the dumbbell badge and the unified Working meta while busy (owner, 2026-10-10)", () => {
		const html = render(item({ kind: "practice", busy: true }));
		assert.match(html, /In Arbeit…/);
		assert.doesNotMatch(html, /Practicing…/);
		assert.match(html, /aria-label="Übungssitzung"/);
	});

	it("a teaching row carries neither", () => {
		const html = render(item({}));
		assert.doesNotMatch(html, /Übungssitzung/);
		assert.doesNotMatch(html, /Practicing…/);
	});

	it("busy teaching rows say the same unified Working", () => {
		const html = render(item({ busy: true }));
		assert.match(html, /In Arbeit…/);
	});

	it("a practice row with a posed problem says the problem is waiting", () => {
		const html = render(item({ kind: "practice", pendingProblem: true }));
		assert.match(html, /Aufgabe offen ·/);
	});

	it("the practice badge and waiting state follow the current hybrid mode", () => {
		const practice = render(item({ kind: "teach", activeMode: "practice", pendingProblem: true }));
		assert.match(practice, /aria-label="Übungssitzung"/);
		assert.match(practice, /Aufgabe offen ·/);
		const ilm = render(item({ kind: "practice", activeMode: "ilm" }));
		assert.doesNotMatch(ilm, /Übungssitzung|Problem waiting/);
	});

	it("a live turn takes precedence over waiting status", () => {
		const html = render(item({ activeMode: "practice", pendingProblem: true, busy: true }));
		assert.match(html, /In Arbeit…/);
		assert.doesNotMatch(html, /Aufgabe offen/);
	});
});

/**
 * Wave 6 chunk A — the deletion + context-menu seams on the sidebar:
 * SessionRow's right-click seam (always carries the row testid now), the
 * inline RenameRow (same geometry, select-all entry), and the two-option
 * delete dialog's plain-language copy (the locked design: both options
 * name their reach, the graph-touching one says so).
 */

const chat: ChatListItem = {
	id: "c1",
	title: "Wave mechanics",
	updatedAt: new Date().toISOString(),
	busy: false,
} as unknown as ChatListItem;

describe("SessionRow — the right-click seam", () => {
	it("rows carry the session-row testid (context menu anchors to it)", () => {
		const html = renderToStaticMarkup(<SessionRow chat={chat} active={false} onOpen={() => {}} />);
		assert.ok(html.includes('data-testid="session-row"'));
	});
});

describe("RenameRow — the inline rename surface", () => {
	it("renders the draft input with the current title, keeping the meta line", () => {
		const html = renderToStaticMarkup(
			<RenameRow chat={chat} onCommit={() => {}} onCancel={() => {}} />,
		);
		assert.ok(html.includes('data-testid="session-rename-input"'));
		// controlled draft starts from the current title
		assert.ok(html.includes(`value="${chat.title}"`));
		// the meta line rides along (row never changes height mid-edit)
		assert.ok(html.includes("session-rename-row"));
		// (owner, polish round) NOTHING MOVES: no status spacer, no input
		// border/padding — the draft text sits at the idle row's title x,
		// and the input is the ONLY shift-proof editing cue (underline).
		assert.ok(!html.includes("w-3.5 shrink-0"), "no always-on spacer (idle rows have none)");
		const input = html.split('data-testid="session-rename-input"')[1]?.split("/>")[0] ?? "";
		assert.ok(input.includes("px-0"), "input carries no left padding");
		assert.ok(input.includes("border-b"), "the underline is the editing cue");
		assert.ok(!input.includes("bg-background"), "no filled field box — text stays put");
	});
});

describe("DeleteSessionDialog — the node-dialog shape (owner flow rework 2026-09-24; portals no-op in SSR; pin the pure body)", () => {
	it("closed (chat=null) renders nothing", () => {
		const html = renderToStaticMarkup(
			<DeleteSessionDialog chat={null} onClose={() => {}} onDeleted={() => {}} />,
		);
		assert.equal(html, "");
	});

	it("red mono title 'Delete session?' (abort-turn look), the session name below in mono at normal size, no code-block chrome", () => {
		const html = renderToStaticMarkup(
			<DeleteSessionBody
				chat={{ id: "c1", title: "Orbital mechanics" }}
				traces={false}
				busy={false}
				failure={null}
				onTraces={() => {}}
				onClose={() => {}}
				onRun={() => {}}
			/>,
		);
		assert.match(html, /Sitzung löschen\?/);
		const title = html.match(/<h2[^>]*>/)?.[0] ?? "";
		assert.match(title, /text-sm font-semibold text-destructive/); // red, abort-turn look (owner, 2026-10-13)
		assert.ok(!title.includes("font-title"), "no serif display title");
		// the name: mono, normal text-sm size (owner, 2026-10-13), NO bg-muted code-block chrome
		const name = html.match(/data-testid="session-name-code"[^>]*>/)?.[0] ?? "";
		assert.match(name, /font-mono text-sm/);
		assert.ok(!name.includes("bg-muted"), "no code-block chrome");
		assert.match(html, /data-testid="session-name-code"[^>]*>Orbital mechanics</);
	});

	it("one unchecked-by-default checkbox for the graph traces — the graph-touching consequence says so", () => {
		const html = renderToStaticMarkup(
			<DeleteSessionBody
				chat={{ id: "c1", title: "Orbital mechanics" }}
				traces={false}
				busy={false}
				failure={null}
				onTraces={() => {}}
				onClose={() => {}}
				onRun={() => {}}
			/>,
		);
		// unchecked by default (preserve-graph) — React SSR omits the
		// attribute when false, so pin its ABSENCE on the rendered input
		assert.ok(!/"checked"/.test(html), "unchecked by default");
		// plain-language consequences on the checkbox body
		assert.ok(html.includes(TRACES_COPY.title));
		assert.ok(html.includes("dieser Sitzung werden entfernt"));
		assert.ok(html.includes("bleiben erhalten"));
		// the old two-button design is gone
		assert.ok(!html.includes("delete-option-preserve"));
		assert.ok(!html.includes("delete-option-nodes"));
	});

	it("bottom row matches the node dialog: quiet Cancel + destructive-red Delete", () => {
		const html = renderToStaticMarkup(
			<DeleteSessionBody
				chat={{ id: "c1", title: "Orbital mechanics" }}
				traces={true}
				busy={true}
				failure={null}
				onTraces={() => {}}
				onClose={() => {}}
				onRun={() => {}}
			/>,
		);
		assert.match(html, /data-testid="delete-cancel"[^>]*>Abbrechen</);
		const del = html.match(/data-testid="delete-confirm"[^>]*>/)?.[0] ?? "";
		assert.match(del, /border-destructive\/50/);
		assert.match(html, /data-testid="delete-confirm"[^>]*>Wird gelöscht…</); // busy label on Delete
		// the checkbox survives a busy render (disabled, not unmounted)
		assert.match(html, /data-testid="delete-traces-checkbox"[^>]*disabled=""/);
	});
});

const folder = { id: "f1", name: "Physics", parentId: null, createdAt: "2026-10-01T00:00:00.000Z" };
const row = (depth: number, open: boolean, compact = false) => renderToStaticMarkup(
	<SidebarFolderRow folder={folder} depth={depth} open={open} compact={compact} dropActive={false} renaming={false} draggable
		onToggle={() => {}} onContextMenu={() => {}} onRename={async () => {}} onRenameDone={() => {}} />,
);

it("nested rows still start at the parent's rail without a rule on the folder heading itself", () => {
	assert.equal(sidebarRail(0), 15);
	assert.deepEqual([sidebarRuleInset(0), sidebarRuleInset(1), sidebarRuleInset(2)], [0, 15, 33]);
	assert.deepEqual(sidebarRowBox(2), { marginLeft: 33, paddingLeft: 15 });
	assert.deepEqual(sidebarFolderBox(0), { marginLeft: 0, paddingLeft: 8 }, "the chevron glyph lines up with session titles at 12px");
	const html = row(1, false);
	assert.match(html, /data-testid="sidebar-folder-row-f1"[^>]*style="margin-left:15px"/);
	assert.match(html, /data-testid="sidebar-folder-f1"[^>]*style="padding-left:11px"/);
	assert.doesNotMatch(html + row(1, true), /data-sidebar-folder-rule|border-bottom/);
});

it("folder names use the reading font by default and the same compact styling as sessions when enabled", () => {
	assert.match(row(0, false), /font-prose[^>]*>Physics/);
	const compact = row(0, false, true);
	assert.match(compact, /\bh-8\b/);
	const button = compact.match(/<button\b[^>]*>/)?.[0] ?? "";
	assert.match(button, /hover:bg-accent/);
	assert.doesNotMatch(button, /transition-colors|duration-\d/);
	assert.match(compact, /\bfont-ui\b[^>]*>Physics/);
});

it("folder boundaries use top and bottom rules aligned to the parent rail", () => {
	assert.match(renderToStaticMarkup(<SidebarFolderRule depth={0} edge="top" />), /data-sidebar-folder-rule="top"[^>]*\btop-0[^>]*style="left:0"/);
	assert.match(renderToStaticMarkup(<SidebarFolderRule depth={2} edge="bottom" />), /data-sidebar-folder-rule="bottom"[^>]*\bbottom-0[^>]*style="left:33px"/);
	assert.match(renderToStaticMarkup(<NewFolderRow depth={1} onCreate={async () => {}} onDone={() => {}} />), /style="margin-left:15px;padding-left:11px"/);
});

it("the folder Delete reuses the session dialog's surface with plural wording", async () => {
	const { DeleteSessionBody, folderDeleteCopy } = await import("../components/delete-session-dialog.tsx");
	const copy = folderDeleteCopy({ sessions: 3, subfolders: 1, notes: 2, parentName: null });
	const html = renderToStaticMarkup(<DeleteSessionBody chat={{ id: "f1", title: "Physics" }} copy={copy} traces={false} busy={false}
		failure={null} onTraces={() => {}} onClose={() => {}} onRun={() => {}} />);
	assert.match(html, /data-testid="delete-folder-dialog"/);
	assert.match(html, /Ordner löschen\?/);
	assert.match(html, />Physics</);
	assert.match(html, /3 Sitzungen und 1 Unterordner/);
	assert.match(html, /2 importierte Notizdateien werden auf die oberste Ebene verschoben\./);
	assert.match(html, /Auch Einträge im Wissensgraphen entfernen/);
	assert.match(html, /data-testid="delete-traces-checkbox"/);
	const one = folderDeleteCopy({ sessions: 1, subfolders: 0, notes: 1, parentName: "Top" });
	assert.match(one.body, /1 Sitzung/);
	assert.match(one.body, /1 importierte Notizdatei wird nach «Top» verschoben\./);
});
