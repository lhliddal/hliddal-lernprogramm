import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Subject } from "../src/core/subjects.ts";

test("the profile catalog preserves legacy subjects and protects writes and source access", async t => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "subject-catalog-")));
	const previous = process.env.LH_DATA_DIR;
	process.env.LH_DATA_DIR = root;
	t.after(() => {
		if (previous === undefined) delete process.env.LH_DATA_DIR;
		else process.env.LH_DATA_DIR = previous;
		rmSync(root, { recursive: true, force: true });
	});

	const { subjectCatalog, updateSubjectCatalog } = await import("../src/server/subject-catalog.ts");
	const { subjectChoices, subjectContext } = await import("../src/agent/subjects.ts");
	const { setFileAccessPolicy } = await import("../src/agent/tools/file-access.ts");
	assert.deepEqual((await subjectCatalog()).subjects, []);

	const notes = join(root, "docs");
	mkdirSync(notes);
	const formula = join(notes, "formula.pdf");
	const script = join(notes, "script.pdf");
	const unavailable = join(notes, "old.pdf");
	const protectedFile = join(notes, ".env");
	for (const file of [formula, script, protectedFile]) writeFileSync(file, "fixture");
	const initial: Subject[] = [{
		id: "control-26",
		title: "Regelungstechnik",
		semester: "HS 26",
		sources: [{ label: "Formeln", path: formula, kind: "pdf" }],
	}];
	const raw = JSON.stringify([{ ...initial[0], materials: { Serien: notes }, sources: [
		{ ...initial[0]!.sources[0], documentType: "formula" },
		{ label: "Index", kind: "book", path: "index.md" },
		{ label: "Skript", kind: "pdf", documentType: "script", path: script },
	] }]);
	writeFileSync(join(root, "subjects.json"), raw);
	const legacy = await subjectCatalog();
	assert.deepEqual(legacy.subjects, initial);

	const request = {
		revision: legacy.revision,
		subjects: [{
			...initial[0]!,
			archived: true,
			instructions: "Verwende die Vorlesungsnotation.",
			sources: [
				{ ...initial[0]!.sources[0]!, exam: "provided", editable: false },
				{ label: "ZSF", path: script, kind: "pdf", exam: "forbidden", editable: true },
				{ label: "Alte Sammlung", path: unavailable, kind: "pdf" },
				{ label: "Vertraulicher Pfad", path: protectedFile, kind: "pdf" },
			],
		}],
	};
	const [saved, competing] = await Promise.all([
		updateSubjectCatalog(request),
		updateSubjectCatalog(request),
	]);
	assert.ok(saved.ok);
	assert.deepEqual(competing.ok ? null : competing.status, 409);
	assert.equal(saved.catalog.availability[formula], true);
	assert.equal(saved.catalog.availability[unavailable], false);
	assert.equal(saved.catalog.availability[protectedFile], false);
	assert.equal(saved.catalog.availability[notes], undefined);
	assert.equal(readFileSync(join(root, `subjects.json.${legacy.revision}.bak`), "utf8"), raw);
	const choices = await subjectChoices();
	assert.equal(choices[0]?.archived, true);
	assert.equal(choices[0]?.sources[0]?.exam, "provided");
	assert.equal(JSON.stringify(choices).includes(formula), false);

	const updated = await subjectContext("control-26");
	assert.match(updated.prompt, /Wird an der Prüfung abgegeben, keine Bearbeitungsvorschläge/);
	assert.match(updated.prompt, /"ZSF".*Prüfungsstatus laut Facheinstellungen: An der Prüfung verboten .*selbst bearbeitbar/);
	assert.match(updated.prompt, /"Alte Sammlung".*Prüfungszulassung unbekannt/);
	assert.match(updated.prompt, /Verwende die Vorlesungsnotation/);
	assert.equal(updated.prompt.includes(protectedFile), false);
	assert.equal(updated.prompt.includes(formula), false);
	assert.equal(updated.refs.get("@zsf")?.path, formula);
	assert.equal(updated.refs.get("@zsf-2")?.path, script);
	assert.equal(updated.refs.has("@serien"), false);
	assert.equal(updated.refs.size, 2);

	const missingId = await updateSubjectCatalog({ revision: saved.catalog.revision, subjects: [] });
	assert.deepEqual(missingId.ok ? null : missingId.status, 400);
	const badExam = structuredClone(request.subjects);
	badExam[0]!.sources[0]!.exam = "invalid";
	const badValue = await updateSubjectCatalog({ revision: saved.catalog.revision, subjects: badExam });
	assert.deepEqual(badValue.ok ? null : badValue.status, 400);
	assert.deepEqual((await subjectCatalog()).subjects, saved.catalog.subjects);

	setFileAccessPolicy(() => ({ restricted: true, folders: [] }));
	t.after(() => setFileAccessPolicy(() => ({ restricted: false, folders: [] })));
	const restricted = await subjectContext("control-26");
	assert.equal(restricted.prompt.includes(formula), false);
	assert.equal(restricted.refs.size, 0);
	assert.equal((await subjectCatalog()).availability[formula], false);
	assert.equal((await subjectCatalog()).availability[notes], undefined);
});
