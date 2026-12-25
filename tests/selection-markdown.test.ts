import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { fromMarkdown, type Options } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { mathFromMarkdown } from "mdast-util-math";
import { gfm } from "micromark-extension-gfm";
import { math } from "micromark-extension-math";
import { selectedHtmlToMarkdown } from "../components/selection-markdown.ts";
import { captureSelection, chunkPoint, rawRangeFor, readSourceText, resolveCitationRange, selectorFromBoundaries, sourceElements } from "../components/selection-text.ts";
import { createTextSelector } from "../src/core/citations.ts";

function convert(html: string): string {
	const { document } = parseHTML(`<html><body>${html}</body></html>`);
	return selectedHtmlToMarkdown(document.body);
}

function read(markdown: string) {
	return fromMarkdown(markdown, {
		// Core plugins can install another copy of micromark's types, with
		// different compile-time token augmentations but the same runtime API.
		extensions: [gfm(), math()] as unknown as NonNullable<Options["extensions"]>,
		mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
	}).children;
}

describe("selectedHtmlToMarkdown", () => {
	it("keeps emphasis and link labels, never hidden destinations or image metadata", () => {
		const markdown = convert('<p><strong><em>Teil</em></strong> <a href="https://example.com/quelle" title="private">Quelle</a><img src="local.png" alt="secret"> <del>alt</del></p>');
		assert.equal(markdown, "***Teil*** Quelle ~~alt~~");
	});

	it("escapes a prose run split across nested transparent wrappers and link labels", () => {
		const markdown = convert('<p>Split: &amp;<span><a href="https://example.test">#41;</a></span></p><p><span>7</span><span>)</span> literal prose.</p>');
		assert.equal(markdown, "Split: &#38;#41;\n\n7&#41; literal prose.");
	});

	it("keeps a selected ordered list's numbering and nested bullets", () => {
		const [list] = read(convert('<ol start="4"><li>Vierter<ul><li><em>Unterpunkt</em></li></ul></li><li>Fünfter</li></ol>'));
		assert.ok(list?.type === "list" && list.ordered);
		assert.equal(list.start, 4);
		assert.equal(list.children.length, 2);
		const nested = list.children[0]?.children[1];
		assert.ok(nested?.type === "list" && !nested.ordered);
		const paragraph = nested.children[0]?.children[0];
		assert.ok(paragraph?.type === "paragraph");
		assert.equal(paragraph.children[0]?.type, "emphasis");
	});

	it("keeps checked and unchecked task items alongside ordinary bullets", () => {
		const [list] = read(convert(`<ol start="4">
			<li><span data-selection-task="checked">task</span>Erledigt</li>
			<li><p><span data-selection-task="unchecked">task</span>Offen</p><ul><li>Unterpunkt</li></ul></li>
			<li>Hinweis</li>
		</ol>`));
		assert.ok(list?.type === "list" && list.ordered && list.start === 4);
		assert.deepEqual(list.children.map(item => item.checked), [true, false, null]);
		assert.equal(list.children[1]?.children[1]?.type, "list");
	});

	it("passes through a table's original atomic Markdown, including pipes and math", () => {
		const table = "| Norm   | Ausdruck |\n| :---: | -------: |\n" + String.raw`| $\left\|x\right\|$ | **stark** |`;
		const { document } = parseHTML("<html><body><div>table placeholder</div></body></html>");
		document.body.firstElementChild!.setAttribute("data-selection-markdown", table);
		assert.equal(selectedHtmlToMarkdown(document.body), table);
	});

	it("round-trips fenced code indentation, blank lines and backticks", () => {
		const source = '  vorher\n\n    console.log(`innen`);\n```\n  ````\nnachher \\[literal\\] |';
		const blocks = read(convert(`<pre><code class="language-javascript">${source}\n</code></pre>`));
		assert.equal(blocks.length, 1);
		const [code] = blocks;
		assert.ok(code?.type === "code");
		assert.equal(code.lang, "javascript");
		assert.equal(code.value, source);
	});

	it("retains Streamdown code-line wrappers instead of joining their text", () => {
		const markdown = convert('<pre><code data-selection-lines=""><span><span>&amp;</span><span>#41;</span></span><span>\n</span><span>7) literal code</span></code></pre>');
		assert.equal(markdown, "```\n&#41;\n\n7) literal code\n```");
	});

	it("does not escape inline code as prose", () => {
		const code = String.raw`\[x\] | $ &copy;`;
		assert.equal(convert(String.raw`<p><code>\[x\] | $ &amp;copy;</code></p>`), "`" + code + "`");
	});

	it("renders inline and display math while keeping literal dollar signs as text", () => {
		const [paragraph, display] = read(convert(String.raw`<p>Preise $3 und $5, Formel <span data-selection-tex="x^2 + \$7">Formel</span>.</p>
			<span data-selection-tex="\int_0^1 x\,dx" data-selection-display>Formel</span>`));
		assert.ok(paragraph?.type === "paragraph");
		const [text, inline] = paragraph.children;
		assert.ok(text?.type === "text" && inline?.type === "inlineMath");
		assert.equal(text.value, "Preise $3 und $5, Formel ");
		assert.equal(inline.value, String.raw`x^2 + \$7`);
		assert.ok(display?.type === "math");
		assert.equal(display.value, String.raw`\int_0^1 x\,dx`);
	});

	it("round-trips ordinary punctuation without inventing Markdown formatting", () => {
		const text = String.raw`[Text] *wörtlich*, ~~Text~~, a_b, 3 > 2 & 1 < 3 &copy; &#42; &#x2a; \[x\] \(y\).`;
		const markdown = convert(String.raw`<p>[Text] *wörtlich*, ~~Text~~, a_b, 3 &gt; 2 &amp; 1 &lt; 3 &amp;copy; &amp;#42; &amp;#x2a; \[x\] \(y\).</p>`);
		assert.doesNotMatch(markdown, /\\/);
		const [paragraph] = read(markdown);
		assert.ok(paragraph?.type === "paragraph");
		assert.equal(paragraph.children.length, 1);
		const [literal] = paragraph.children;
		assert.ok(literal?.type === "text");
		assert.equal(literal.value, text);
	});
});

function viewport(html: string) {
	const { document } = parseHTML(`<html><body><div id="v">${html}</div></body></html>`);
	return document.getElementById("v")!;
}

const transcript = `
<div data-source-message-id="m1"><p>alpha <b>beta</b></p><p>gamma</p></div>
<button>Copy</button>
<div data-source-message-id="m2"><p>other</p></div>
<div data-source-message-id="m1"><p>delta<span aria-hidden="true">x</span></p><ul><li>one</li><li>two</li></ul></div>`;

describe("readSourceText", () => {
	it("joins one message's text parts in DOM order with single line breaks", () => {
		const v = viewport(transcript);
		const { text } = readSourceText(sourceElements(v, "m1"));
		assert.equal(text, "alpha beta\ngamma\ndelta\none\ntwo");
	});

	it("reads KaTeX as its TeX source, display math with double dollars", () => {
		const v = viewport(`<div data-source-message-id="m"><p>so <span class="katex"><span class="katex-mathml"><math><semantics><mrow/><annotation encoding="application/x-tex">x^2</annotation></semantics></math></span><span class="katex-html" aria-hidden="true">x2</span></span> grows</p><span class="katex-display"><span class="katex"><annotation encoding="application/x-tex">\\int f</annotation></span></span></div>`);
		const { text, chunks } = readSourceText(sourceElements(v, "m"));
		assert.equal(text, "so $x^2$ grows\n$$\\int f$$");
		assert.equal(chunks.filter((c) => c.atomic).length, 2);
	});

	it("ignores whitespace-only text between block elements", () => {
		const v = viewport(`<div data-source-message-id="m"><ol>\n<li>one</li>\n<li>two</li>\n</ol>\n<p>three</p></div>`);
		assert.equal(readSourceText(sourceElements(v, "m")).text, "one\ntwo\nthree");
	});

	it("skips formulas without a TeX annotation", () => {
		const v = viewport(`<div data-source-message-id="m"><p>a <span class="katex"><span>?</span></span> b</p></div>`);
		assert.equal(readSourceText(sourceElements(v, "m")).text, "a  b");
	});
});

const table = "| Key | Value |\n| --- | --- |\n| entry | **highlight** |";
const diagram = "```mermaid title=example\nflowchart LR\nAlpha --> Beta\n```";
const plugin = "```lesson title=example\noriginal code\n```";
const following = "Immediately after the table";
const lastLine = "End after the diagram";

function blockFixture() {
	const v = viewport(`<div data-source-message-id="m"><p id="before">Opening</p><div id="table"><table><thead><tr><th>Key</th><th>Value</th></tr></thead><tbody><tr><td>entry</td><td><strong>highlight</strong></td></tr></tbody></table></div><p id="after-table">${following}</p><div id="diagram"><svg><text>Alpha</text></svg></div><div id="plugin"><span>Plugin preview</span></div><p id="end">${lastLine}</p></div>`);
	const tableNode = v.querySelector("table")!;
	const diagramNode = v.querySelector("#diagram")!;
	const pluginNode = v.querySelector("#plugin")!;
	for (const [node, source] of [[tableNode, table], [diagramNode, diagram], [pluginNode, plugin]] as const) node.setAttribute("data-selection-markdown", source);
	// Linkedom supplies DOM nodes but not text offset ranges. Record the real
	// endpoints the resolver sets; capture gets an explicit intersecting-node set.
	const makeRange = (start?: Node, end?: Node, from = 0, to = 0, covered: readonly Node[] = []) => ({
		startContainer: start!, endContainer: end!, startOffset: from, endOffset: to,
		cloneRange() { return makeRange(this.startContainer, this.endContainer, this.startOffset, this.endOffset, covered); },
		intersectsNode(node: Node) { return covered.some(point => node === point || node.contains(point)); },
		setStart(node: Node, offset: number) { this.startContainer = node; this.startOffset = offset; },
		setEnd(node: Node, offset: number) { this.endContainer = node; this.endOffset = offset; },
		setStartBefore(node: Node) { this.setStart(node.parentNode!, Array.from(node.parentNode!.childNodes).indexOf(node as ChildNode)); },
		setEndAfter(node: Node) { this.setEnd(node.parentNode!, Array.from(node.parentNode!.childNodes).indexOf(node as ChildNode) + 1); },
	});
	Object.assign(v.ownerDocument, { createRange: () => makeRange() });
	Object.assign(v.ownerDocument.defaultView!, { getComputedStyle: () => ({ userSelect: "text" }) });
	const select = (start: Node, end: Node, from: number, to: number, ...between: Node[]) => captureSelection(v, {
		isCollapsed: false, rangeCount: 1, getRangeAt: () => makeRange(start, end, from, to, [start, ...between, end]),
	} as unknown as Selection);
	const quote = v.querySelector("strong")!.firstChild!;
	const before = v.querySelector("#before")!.firstChild!;
	const afterTable = v.querySelector("#after-table")!.firstChild!;
	const diagramLabel = diagramNode.querySelector("text")!.firstChild!;
	const preview = pluginNode.querySelector("span")!.firstChild!;
	const end = v.querySelector("#end")!.firstChild!;
	return { v, select, quote, before, afterTable, diagramLabel, preview, end, tableNode, pluginNode };
}

function endpoints(range: Range | null) {
	assert.ok(range);
	return [range.startContainer, range.startOffset, range.endContainer, range.endOffset];
}

it("selects and resolves complete Markdown blocks even when endpoints touch only part of them", () => {
	const { v, select, quote, before, afterTable, diagramLabel, preview, end, tableNode, pluginNode } = blockFixture();
	const all = select(before, end, 2, 3, quote, afterTable, diagramLabel, preview)!;
	assert.equal(all.selector.text, ["ening", table, following, diagram, plugin, "End"].join("\n\n"));
	assert.deepEqual(endpoints(resolveCitationRange(v, "m", all.selector)), [before, 2, end, 3]);
	const partial = select(quote, preview, 2, 4, afterTable, diagramLabel)!;
	assert.equal(partial.selector.text, [table, following, diagram, plugin].join("\n\n"));
	assert.deepEqual(endpoints(resolveCitationRange(v, "m", partial.selector)), endpoints(partial.range));
	assert.equal(partial.range.startContainer, tableNode.parentNode);
	assert.equal(partial.range.endContainer!.childNodes[partial.range.endOffset - 1], pluginNode);
	assert.equal(select(quote, quote, 1, 3)?.selector.text, table);
	assert.equal(select(diagramLabel, diagramLabel, 1, 3), null, "SVG-only selection remains ineligible");
});

it("resolves legacy text exactly inside and beside newly atomic blocks", () => {
	const { v, quote, afterTable, preview, end } = blockFixture();
	// Before the change this is the projection, including the table cell text
	// and plugin label, but no Mermaid text or blank lines.
	const legacy = ["Opening", "Key", "Value", "entry", "highlight", following, "Plugin preview", lastLine].join("\n");
	for (const [text, start, from, stop, to] of [
		["high", quote, 0, quote, 4], // also a substring of the GFM; never widen this legacy quote
		["light\nImmediately", quote, 4, afterTable, 11],
		["table\nPlugin", afterTable, following.length - 5, preview, 6],
		["End after", end, 0, end, 9],
	] as const) {
		const offset = legacy.indexOf(text);
		const selector = createTextSelector(legacy, offset, offset + text.length)!;
		assert.deepEqual(endpoints(resolveCitationRange(v, "m", selector)), [start, from, stop, to]);
	}
});

const label = "Preview complete";
const duplicatePreview = () => {
	const v = viewport(`<div data-source-message-id="m"><p>Before preview</p><div id="preview"><span>${label}</span></div><p>After preview</p><p id="prose">${label}</p></div>`);
	v.querySelector("#preview")!.setAttribute("data-selection-markdown", plugin);
	Object.assign(v.ownerDocument, { createRange: () => ({
		setStart(node: Node, offset: number) { Object.assign(this, { startContainer: node, startOffset: offset }); },
		setEnd(node: Node, offset: number) { Object.assign(this, { endContainer: node, endOffset: offset }); },
	}) });
	return v;
};

it("prefers a legacy label's exact context to a unique weak hit in prose", () => {
	const v = duplicatePreview();
	const legacy = ["Before preview", label, "After preview", label].join("\n");
	const start = legacy.indexOf(label);
	const selector = createTextSelector(legacy, start, start + label.length)!;
	const rendered = v.querySelector("#preview span")!.firstChild!;
	assert.deepEqual(endpoints(resolveCitationRange(v, "m", selector)), [rendered, 0, rendered, label.length]);
});

it("does not guess at a duplicate legacy label when the Markdown projection has only the prose hit", () => {
	const v = duplicatePreview();
	for (const [prefix, suffix] of [["Prior copy ", " moved"], ["", ""]] as const) {
		assert.equal(resolveCitationRange(v, "m", { text: label, start: 17, end: 17 + label.length, prefix, suffix }), null);
	}
});

it("keeps prose unchanged when a selection stops at the first header or starts after the last cell's text", () => {
	const { v, select, quote, before, afterTable } = blockFixture();
	assert.equal(select(before, v.querySelector("th")!.firstChild!, 0, 0)?.selector.text, "Opening");
	assert.equal(select(quote, afterTable, quote.textContent!.length, 11)?.selector.text, "Immediately");
});

it("does not choose between ambiguous quotes in either projection", () => {
	const v = viewport(`<div data-source-message-id="m"><p>Opening</p><div class="table"><p>old repeated</p></div><div class="table"><p>old repeated</p></div><p>End</p></div>`);
	for (const node of v.querySelectorAll(".table")) node.setAttribute("data-selection-markdown", table);
	for (const text of ["old repeated", table]) {
		assert.equal(resolveCitationRange(v, "m", { text, start: 0, end: text.length, prefix: "", suffix: "" }), null);
	}
});

describe("selectorFromBoundaries", () => {
	it("builds a selector from text-node boundaries", () => {
		const v = viewport(transcript);
		const { text, chunks } = readSourceText(sourceElements(v, "m1"));
		const beta = chunks.find((c) => c.node.textContent === "beta")!;
		const gamma = chunks.find((c) => c.node.textContent === "gamma")!;
		const s = selectorFromBoundaries(text, chunks, { node: beta.node, offset: 1 }, { node: gamma.node, offset: 3 })!;
		assert.equal(s.text, "eta\ngam");
		assert.equal(s.prefix, "alpha b");
	});

	it("widens a boundary inside a formula to the whole formula", () => {
		const v = viewport(`<div data-source-message-id="m"><p>so <span class="katex" data-tex="x^2"><span class="katex-html" aria-hidden="true">x2</span></span> grows</p></div>`);
		const { text, chunks } = readSourceText(sourceElements(v, "m"));
		const so = chunks[0]!;
		const inner = v.querySelector(".katex-html")!.firstChild!;
		assert.equal(selectorFromBoundaries(text, chunks, { node: so.node, offset: 0 }, { node: inner, offset: 1 })!.text, "so $x^2$");
	});

	it("returns null for whitespace-only selections and foreign nodes", () => {
		const v = viewport(transcript);
		const { text, chunks } = readSourceText(sourceElements(v, "m1"));
		const alpha = chunks[0]!;
		assert.equal(selectorFromBoundaries(text, chunks, { node: alpha.node, offset: 5 }, { node: alpha.node, offset: 6 }), null);
		const other = v.querySelector('[data-source-message-id="m2"] p')!.firstChild!;
		assert.equal(selectorFromBoundaries(text, chunks, { node: alpha.node, offset: 0 }, { node: other, offset: 2 }), null);
	});
});

describe("rawRangeFor / chunkPoint", () => {
	it("maps a selector back to raw offsets and DOM points, across whitespace changes", () => {
		const v = viewport(`<div data-source-message-id="m"><p>alpha   beta</p><p>gamma</p></div>`);
		const { text, chunks } = readSourceText(sourceElements(v, "m"));
		const range = rawRangeFor(text, { text: "beta gamma", start: 6, end: 16, prefix: "alpha ", suffix: "" })!;
		assert.equal(text.slice(range.start, range.end), "beta\ngamma");
		const start = chunkPoint(chunks, range.start, "start")!;
		assert.equal(start.node.textContent, "alpha   beta");
		assert.equal(start.offset, 8);
		const end = chunkPoint(chunks, range.end, "end")!;
		assert.equal(end.node.textContent, "gamma");
		assert.equal(end.offset, 5);
	});

	it("returns null when the quote is gone", () => {
		assert.equal(rawRangeFor("nothing here", { text: "beta", start: 0, end: 4, prefix: "", suffix: "" }), null);
	});
});
