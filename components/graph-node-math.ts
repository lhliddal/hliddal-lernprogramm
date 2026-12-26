import { streamdownPlugins } from "@/components/ai-elements/message";
import type { PluginConfig } from "streamdown";

type MarkdownNode = {
	type: string;
	value?: string;
	children?: MarkdownNode[];
	data?: {
		hName: string;
		hProperties: { className: string[] };
		hChildren: { type: "text"; value: string }[];
	};
};

const call = String.raw`[A-Za-z]\((?:-?\d+(?:\.\d+)?|[A-Za-z]?[αβγθλωΩπ])\)`;
const magnitude = String.raw`\|[ \t]*${call}[ \t]*\|`;
const atom = String.raw`(?:${magnitude}|${call}|[αβγθλωΩπ]|-?\d+(?:\.\d+)?)`;
const logarithm = String.raw`(?:\d+(?:\.\d+)?[ \t]*[·×][ \t]*)?log10[ \t]*${magnitude}(?:[ \t]+dB\b)?`;
const notation = new RegExp(
	String.raw`(?<![\p{L}\p{N}_/])(?:${logarithm}|${atom}[ \t]*→[ \t]*${atom}|${magnitude}|${call})(?![\p{L}\p{N}_/])`,
	"gu",
);
const greek: Record<string, string> = { α: "alpha", β: "beta", γ: "gamma", θ: "theta", λ: "lambda", ω: "omega", Ω: "Omega", π: "pi" };

function toTex(text: string) {
	return text
		.replace(/[αβγθλωΩπ]/g, char => `\\${greek[char]} `)
		.replaceAll("→", "\\to ")
		.replaceAll("·", "\\cdot ")
		.replaceAll("×", "\\times ")
		.replaceAll("log10", "\\log_{10}")
		.replace(/[ \t]+dB$/, "\\,\\mathrm{dB}");
}

/** Recover recognisable notation in older graph text after Markdown has
 * identified code, links and existing math. Never rewrite stored statements. */
function remarkGraphNodeMath() {
	return (tree: MarkdownNode) => {
		function visit(node: MarkdownNode) {
			if (!node.children || node.type === "link" || node.type === "linkReference") return;
			node.children = node.children.flatMap(child => {
				if (child.type !== "text" || !child.value) {
					visit(child);
					return [child];
				}
				const parts: MarkdownNode[] = [];
				let end = 0;
				for (const match of child.value.matchAll(notation)) {
					if (match.index > end) parts.push({ type: "text", value: child.value.slice(end, match.index) });
					const value = toTex(match[0]);
					parts.push({ type: "inlineMath", value, data: {
						hName: "code",
						hProperties: { className: ["language-math", "math-inline"] },
						hChildren: [{ type: "text", value }],
					} });
					end = match.index + match[0].length;
				}
				if (!end) return [child];
				if (end < child.value.length) parts.push({ type: "text", value: child.value.slice(end) });
				return parts;
			});
		}
		visit(tree);
	};
}

export const graphNodeMathPlugins = {
	...streamdownPlugins,
	cjk: {
		...streamdownPlugins.cjk!,
		remarkPluginsAfter: [...streamdownPlugins.cjk!.remarkPluginsAfter, remarkGraphNodeMath],
	},
} satisfies PluginConfig;
