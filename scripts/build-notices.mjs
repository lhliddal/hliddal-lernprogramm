import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const standalone = path.join(root, ".next", "standalone");
const output = path.join(root, ".next", "licenses");
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const relative = (base, file) => path.relative(base, file).split(path.sep).join("/");
const noticeName = /^(?:licen[cs]es?|notices?|copyright|third[-_ ]party(?:[-_ ](?:licen[cs]es?|notices?))?|copying|unlicense|ofl|patents)(?:$|[-_. ])/i;
const codeExtension = /\.(?:[cm]?js|tsx?|json|wasm|map|node|css)$/i;

function noticeFiles(directory, noticeDirectory = false) {
	const files = [];
	for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, "en"))) {
		const file = path.join(directory, entry.name);
		const isNotice = noticeName.test(entry.name);
		if (entry.isDirectory() && entry.name !== "node_modules" && !entry.name.startsWith(".")) {
			files.push(...noticeFiles(file, noticeDirectory || isNotice));
		} else if (entry.isFile() && (isNotice || noticeDirectory) && !codeExtension.test(entry.name)) {
			files.push(file);
		}
	}
	return files;
}

// Some published tarballs omit texts supplied by the same upstream project.
// Version-specific texts fetched from upstream are under docs/licenses.
function sharedNotices(name, version) {
	if (name === "@next/env" || name.startsWith("@next/swc-")) return ["node_modules/next/license.md"];
	if (name.startsWith("@napi-rs/canvas-")) return ["node_modules/@napi-rs/canvas/LICENSE"];
	if (name.startsWith("@resvg/resvg-js-")) return ["node_modules/@resvg/resvg-js/LICENSE"];
	if (name.startsWith("sherpa-onnx-")) return ["docs/licenses/sherpa-onnx.txt"];
	if (["@aws-sdk/credential-provider-http", "@aws-sdk/credential-provider-login", "@aws-sdk/nested-clients"].includes(name)) {
		return ["node_modules/@aws-sdk/client-bedrock-runtime/LICENSE"];
	}
	const sharedName = name.startsWith("@earendil-works/pi-") ? "@earendil-works-pi"
		: name.startsWith("embla-carousel-") ? "embla-carousel"
			: name.replaceAll("/", "-");
	const supplement = `docs/licenses/npm/${sharedName}@${version}.txt`;
	if (fs.existsSync(path.join(root, supplement))) return [supplement];
	return [];
}

if (!fs.existsSync(path.join(standalone, "server.js"))) {
	throw new Error("Run npm run build before collecting the desktop notices.");
}

const { packages } = readJson(path.join(root, "package-lock.json"));
const reported = new Set();
const unresolved = [];
const unresolvedTraced = [];
const reports = [];

// Next traces retained files but also compiles dependencies into JS and CSS
// chunks. The installed production closure covers both, including transpiled
// dependencies for which the trace has no separate node_modules entry.
for (const [location, locked] of Object.entries(packages)) {
	if (!location.startsWith("node_modules/")) continue;
	const directory = path.join(root, location);
	const manifest = path.join(directory, "package.json");
	if (!fs.existsSync(manifest)) continue;
	const { name, version, license, author, homepage } = readJson(manifest);
	const traced = fs.existsSync(path.join(standalone, location, "package.json"));
	if (locked.dev && !traced && name !== "tailwindcss") continue;
	if (!traced && (locked.os || locked.cpu || name === "sharp" || name.startsWith("@img/sharp-") || name === "@img/colour")) continue;
	if (name === "electron") continue;
	if (locked.version !== version) throw new Error(`Run npm ci to install the locked version of ${name}.`);
	const label = `${name}@${version}`;
	if (reported.has(label)) continue;
	reported.add(label);

	const sections = noticeFiles(directory).map((file) => [relative(directory, file), fs.readFileSync(file, "utf8")]);
	if (!sections.some(([file]) => /^(?:licen[cs]es?|copying|unlicense|ofl)(?:$|[-_. ])/i.test(file))) {
		for (const supplement of sharedNotices(name, version)) {
			sections.push([supplement, fs.readFileSync(path.join(root, supplement), "utf8")]);
		}
		if (name === "fastdom" || name === "strictdom") {
			const readme = fs.readFileSync(path.join(directory, "README.md"), "utf8");
			const licenseSection = readme.match(/^## License\s*\r?\n([\s\S]*?)(?=^#{1,2} |(?![\s\S]))/m)?.[1];
			if (licenseSection) sections.push(["README.md (License)", licenseSection]);
		}
	}
	if (!sections.length && license === "MIT") {
		const authorName = typeof author === "string" ? author.split("<")[0].trim() : author?.name;
		const attribution = authorName ? `Author: ${authorName}` : `Project: ${homepage || name}`;
		sections.push(["package.json", `${attribution}. The package declares MIT without a separate notice.`],
			["MIT terms (SPDX)", fs.readFileSync(path.join(root, "docs/licenses/npm/MIT.txt"), "utf8")]);
	}
	if (!sections.length) {
		unresolved.push(label);
		if (traced) unresolvedTraced.push(label);
		sections.push(["package.json", "No separate licence or notice text in the published npm package."]);
	}
	const declared = typeof license === "string" ? license : "unspecified";
	reports.push([`${label} · Declared licence: ${declared}`, ...sections.map(([source, contents]) => `\n[${source}]\n${contents.trimEnd()}`)].join("\n"));
}

const electron = path.join(root, "node_modules", "electron");
const electronVersion = readJson(path.join(electron, "package.json")).version;
const browserNotices = ["LICENSE", "LICENSES.chromium.html"];
const builtInPlugins = path.join(standalone, "core-plugins");
const pluginLines = fs.existsSync(builtInPlugins)
	? fs.readdirSync(builtInPlugins).sort().map((name) => {
		const { version } = readJson(path.join(builtInPlugins, name, "manifest.json"));
		return `- ${name} ${version}`;
	})
	: [];

fs.rmSync(output, { recursive: true, force: true });
fs.mkdirSync(output, { recursive: true });
for (const file of browserNotices) {
	fs.copyFileSync(path.join(electron, "dist", file), path.join(output, file === "LICENSE" ? "Electron-LICENSE.txt" : file));
}
fs.copyFileSync(path.join(root, "public", "fonts", "OFL.txt"), path.join(output, "Computer-Modern-Unicode-OFL.txt"));
for (const file of [
	"SOURCES.md",
	"JetBrains-Mono-OFL.txt", "Source-Sans-3-OFL.txt", "KaTeX-Fonts-OFL.txt",
	"Skia-LICENSE.txt", "Canvas-Native-NOTICES.txt",
	"sherpa-onnx.txt", "onnxruntime.txt", "onnxruntime-third-party.txt",
]) {
	fs.copyFileSync(path.join(root, "docs", "licenses", file), path.join(output, file));
}
fs.writeFileSync(path.join(output, "npm-NOTICES.txt"), `npm dependencies

These are the available notices in the installed production dependency graph,
including dependencies which may be incorporated into bundled JavaScript and
CSS. Some packages in that graph may be unused in a particular distribution.
Tailwind CSS is included for its generated stylesheet.

${reports.sort((a, b) => a.localeCompare(b, "en")).join("\n\n" + "=".repeat(72) + "\n\n")}
`);
fs.writeFileSync(path.join(output, "INDEX.txt"), `Hliddal Lernprogramm — Third-party notices

Electron ${electronVersion}
- Electron-LICENSE.txt
- LICENSES.chromium.html

Application dependencies
- npm-NOTICES.txt (npm dependencies and their available texts)
- SOURCES.md (source references and supplemental notices)

Fonts
- Computer-Modern-Unicode-OFL.txt
- JetBrains-Mono-OFL.txt
- Source-Sans-3-OFL.txt
- KaTeX-Fonts-OFL.txt

Core plugins
See the licence and attribution documents in server/standalone/core-plugins in
the app's resources directory.
${pluginLines.join("\n")}
`);
console.log(`[build-notices] Wrote notices for ${reported.size} npm packages and Electron ${electronVersion} to .next/licenses.`);
if (unresolved.length) console.warn(`[build-notices] No separate notice text available for: ${unresolved.sort().join(", ")}`);
if (unresolvedTraced.length) console.warn(`[build-notices] Of those, retained by Next.js: ${unresolvedTraced.sort().join(", ")}`);
