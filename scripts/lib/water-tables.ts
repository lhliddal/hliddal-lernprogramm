import type { PdfTable } from "../../src/agent/subagents/pdf-index.ts";

// Reviewed layouts for the exact Moran edition below. PDF page numbers start at 1.
export const waterPdfDigest = "815bbfb375351695f22903d1ef101f49a857ac0a6f0b7bc1d4232bee9d420b02";

const temperature = "T [°C]";
const pressure = "p [bar]";
const energy = (symbol: string) => `${symbol} [kJ/kg]`;
const entropy = (symbol: string) => `${symbol} [kJ/(kg·K)]`;
const number = /^-?(?:\d+(?:\.\d*)?|\.\d+)$/;
const fields = (line: string) => line.trim().split(/\s+/);

const criticalColumns = ["Substance", "Formula", "M [kg/kmol]", "Tc [K]", "pc [bar]", "Zc [dimensionless]"];
const liquidVaporColumns = [
	"vf × 10³ [m³/kg]", "vg [m³/kg]", ...["uf", "ug", "hf", "hfg", "hg"].map(energy),
	entropy("sf"), entropy("sg"),
];
const solidVaporColumns = [
	temperature, "p [kPa]", "vi × 10³ [m³/kg]", "vg [m³/kg]",
	...["ui", "uig", "ug", "hi", "hig", "hg"].map(energy), ...["si", "sig", "sg"].map(entropy),
];

interface TableRows {
	columns: string[];
	rows: string[][];
	lastRow?: string;
}

function readCritical(lines: string[]): TableRows {
	let lastRow: string | undefined;
	const rows: string[][] = [];
	for (const line of lines) {
		const match = /^(\S.*?)\s+(\S+)\s+(\d+\.\d+)\s+(\S+)\s+(\S+)\s+(\S+)$/.exec(line.trim());
		if (!match) continue;
		const [, substance, formula, mass, tc, pc, zc] = match;
		if (![tc, pc, zc].every(field => field === "—" || number.test(field!))) continue;
		lastRow = line;
		rows.push([substance!.replace(/\s+/g, " "), formula!, mass!, tc!, pc!, zc!]);
	}
	return { columns: criticalColumns, rows, lastRow };
}

function readSaturation(lines: string[], page: number): TableRows {
	const ice = page === 13;
	let lastRow: string | undefined;
	const rows: string[][] = [];
	for (const line of lines) {
		const row = fields(line);
		if (row.length !== (ice ? 13 : 12) || !row.every(field => number.test(field))) continue;
		if (ice) {
			// In the rendered original, T below zero and the solid's ui, hi, si
			// start with a minus glyph. Both text extractors map that glyph to "2".
			const signedColumns = rows.length < 2 ? [4, 7, 10] : [0, 4, 7, 10];
			for (const col of signedColumns) {
				if (!row[col]?.startsWith("2")) throw Error("Unexpected A-6 minus glyph on PDF page 13");
				row[col] = "-" + row[col].slice(1);
			}
			rows.push(row);
		} else if (row[0] === row.at(-1)) {
			rows.push(row.slice(0, -1));
		} else {
			continue;
		}
		lastRow = line;
	}
	const axes = page <= 5 ? [temperature, pressure] : [pressure, temperature];
	return { columns: ice ? solidVaporColumns : [...axes, ...liquidVaporColumns], rows, lastRow };
}

function readPressureBlocks(lines: string[], page: number): TableRows {
	const compressed = page === 12;
	let lastRow: string | undefined;
	const pressureRows: { bar: string; sat?: string; rows: string[][] }[] = [];
	let block: typeof pressureRows = [];
	// In Poppler's layout, even printed pages have margin notes to the left.
	// Use the T header to skip those notes before comparing the data rows.
	const heading = lines.find(line => /^\s*T\s+v\b/.test(line));
	const start = Math.max(0, (heading?.search(/\S/) ?? 0) - 1);
	const leftEntropy = heading?.search(/\bs\b/) ?? -1;
	for (const line of lines) {
		const pressures = [...line.matchAll(/\bp 5 ([\d.]+) bar 5 ([\d.]+) MPa\b/g)];
		if (pressures.length) {
			if (pressures.length !== 2 || pressures.some(([, bar, mpa]) => Math.abs(Number(bar) / 10 - Number(mpa)) > 1e-10)) {
				throw Error(`Invalid pressure heading on PDF page ${page}`);
			}
			block = pressures.map(([, bar]) => ({ bar: bar!, rows: [] }));
			pressureRows.push(...block);
			continue;
		}
		if (!block.length || /^\s*v 5 \(table value\)/.test(line)) continue;
		const saturation = [...line.matchAll(/\(\s*Tsat 5 ([\d.]+)8C\)/g)];
		if (saturation.length) {
			saturation.forEach((value, i) => { block[i]!.sat = value[1]; });
			continue;
		}
		const data = line.slice(start);
		const [t, ...values] = fields(data);
		if (t !== "Sat." && (!number.test(t ?? "") || values[0] === "bar")) continue;
		const firstNote = values.findIndex(value => !number.test(value));
		const numeric = firstNote < 0 ? values : values.slice(0, firstNote);
		if (numeric.length !== 4 && numeric.length !== 8) throw Error(`Incomplete row on PDF page ${page}: ${line}`);
		const firstValue = start + (data.match(/^\s*\S+\s+/)?.[0].length ?? 0);
		if (numeric.length === 4 && firstValue >= leftEntropy) {
			throw Error(`Unexpected right-only row on PDF page ${page}: ${line}`);
		}
		for (const [i, part] of block.entries()) {
			const row = numeric.slice(i * 4, i * 4 + 4);
			if (!row.length) continue;
			const temp = t === "Sat." ? part.sat : t;
			if (!temp) throw Error(`Missing saturation temperature on PDF page ${page}`);
			part.rows.push([part.bar, temp, ...row, t === "Sat." ? "Sat." : "—"]);
		}
		lastRow = line;
	}
	return {
		columns: [pressure, temperature, compressed ? "v × 10³ [m³/kg]" : "v [m³/kg]", energy("u"), energy("h"), entropy("s"), "Saturation mark"],
		rows: pressureRows.flatMap(part => part.rows),
		lastRow,
	};
}

// Keep the printed table title on continuation pages. Check it against the first page at preparation time.
const layouts = [
	{ id: "A-1", title: "Atomic or Molecular Weights and Critical Properties of Selected Elements and Compounds", counts: [27] },
	{ id: "A-2", title: "Properties of Saturated Water (Liquid–Vapor): Temperature Table", counts: [35, 35] },
	{ id: "A-3", title: "Properties of Saturated Water (Liquid–Vapor): Pressure Table", counts: [40, 10] },
	{ id: "A-4", title: "Properties of Superheated Water Vapor", counts: [71, 72, 70, 65] },
	{ id: "A-5", title: "Properties of Compressed Liquid Water", counts: [66] },
	{ id: "A-6", title: "Properties of Saturated Water (Solid–Vapor): Temperature Table", counts: [22] },
];

export function prepareWaterTables(pages: Map<number, string>, reference: string[]) {
	const prepared = new Map(pages);
	const tables: PdfTable[] = [];
	let page = 2; // Conversions and table of contents precede A-1.
	for (const { id, title, counts } of layouts) {
		if (!reference[page]?.replace(/\s+/g, " ").includes(title)) throw Error(`Check title of ${id}`);
		for (const count of counts) {
			page++;
			const text = pages.get(page);
			const original = reference[page - 1];
			if (!text || !original?.includes("TABLE " + id)) throw Error(`Missing ${id} on PDF page ${page}`);
			const lines = text.split("\n");
			const parse = page === 3 ? readCritical : page >= 8 && page <= 12 ? readPressureBlocks : readSaturation;
			const values = parse(lines, page);
			const verified = parse(original.split("\n"), page);
			if (values.rows.length !== count || JSON.stringify(values.rows) !== JSON.stringify(verified.rows)) {
				throw Error(`Check ${id} on PDF page ${page}: ${values.rows.length} extracted, ${verified.rows.length} reference, ${count} expected`);
			}
			const name = `${id} ${title}`;
			const titleOrHeader = /^(?:Chemical M Tc pc Zc pcvc|Specific Volume Internal Energy Enthalpy Entropy|T v\b)/;
			const start = lines.findIndex(line => titleOrHeader.test(line));
			const end = values.lastRow ? lines.lastIndexOf(values.lastRow) : -1;
			if (start < 0 || end <= start) throw Error(`Check ${id} layout on PDF page ${page}`);
			const header = page === 3 ? [name, "Zc = pc·vc/(R·Tc)", ""] : [name];
			lines.splice(start, end - start + 1, ...header, values.columns.join(" | "), ...values.rows.map(row => row.join(" | ")), "");
			prepared.set(page, lines.join("\n")
				.replace(/^= 10 ?2 kPa$/gm, "= 100 kPa")
				.replace(/^vf? 5 \(table value\)\/1000.*$/gm, `${page === 13 ? "vi" : page === 12 ? "v" : "vf"} = (table value)/1000`));
			tables.push({ page, name, columns: values.columns, rows: values.rows });
		}
	}
	return { pages: prepared, tables };
}
