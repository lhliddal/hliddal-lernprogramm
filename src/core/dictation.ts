export const DICTATION_ENGINES = [
	{ id: "deepgram", label: "Deepgram", keyId: "DEEPGRAM_API_KEY" },
	{ id: "parakeet", label: "Parakeet (lokal)" },
	{ id: "custom", label: "Eigener Transkriptionsserver" },
	{ id: "openai", label: "OpenAI", keyId: "OPENAI_API_KEY" },
	{ id: "groq", label: "Groq", keyId: "GROQ_API_KEY" },
] as const;
export type DictationEngineId = (typeof DICTATION_ENGINES)[number]["id"];
export function isDictationEngineId(value: unknown): value is DictationEngineId {
	return DICTATION_ENGINES.some(engine => engine.id === value);
}
export const GROQ_DICTATION_MODELS = ["whisper-large-v3-turbo", "whisper-large-v3"] as const;
export type GroqDictationModel = (typeof GROQ_DICTATION_MODELS)[number];
export function isGroqDictationModel(value: unknown): value is GroqDictationModel {
	return GROQ_DICTATION_MODELS.some(model => model === value);
}
export const DICTATION_SAMPLE_RATE = 16000;
/** Batch engines buffer at most ten minutes of mono s16le audio. */
export const DICTATION_MAX_PCM_BYTES = 10 * 60 * DICTATION_SAMPLE_RATE * 2;

/** Preserve configured legacy Deepgram setups without picking a cloud
 * engine for a new learner. Other API keys never select dictation. */
export function selectedDictationEngine(engine: DictationEngineId | undefined, deepgramKeyPresent: boolean): DictationEngineId | null {
	return engine ?? (deepgramKeyPresent ? "deepgram" : null);
}

/** Nova-3 monolingual language codes, including documented locale aliases.
 * Source: https://developers.deepgram.com/docs/models-languages-overview
 * Mehrsprachig is a separate mode; its supported language set differs.
 */
const NOVA_3_LANGUAGES = [
	["Afrikaans", ["af", "af-ZA"]],
	["Arabisch", ["ar", "ar-AE", "ar-SA", "ar-QA", "ar-KW", "ar-SY", "ar-LB", "ar-PS", "ar-JO", "ar-EG", "ar-SD", "ar-TD", "ar-MA", "ar-DZ", "ar-TN", "ar-IQ", "ar-IR"]],
	["Armenisch", ["hy"]],
	["Assamesisch", ["as", "as-IN"]],
	["Belarussisch", ["be"]],
	["Bengalisch", ["bn"]],
	["Bosnisch", ["bs"]],
	["Bulgarisch", ["bg"]],
	["Katalanisch", ["ca"]],
	["Chinesisch (Kantonesisch, traditionell)", ["zh-HK"]],
	["Chinesisch (Mandarin, vereinfacht)", ["zh", "zh-CN", "zh-Hans"]],
	["Chinesisch (Mandarin, traditionell)", ["zh-TW", "zh-Hant"]],
	["Kroatisch", ["hr"]],
	["Tschechisch", ["cs", "cs-CZ"]],
	["Dänisch", ["da", "da-DK"]],
	["Niederländisch", ["nl"]],
	["Englisch", ["en", "en-US", "en-AU", "en-GB", "en-IN", "en-NZ"]],
	["Estnisch", ["et"]],
	["Finnisch", ["fi"]],
	["Flämisch", ["nl-BE"]],
	["Französisch", ["fr", "fr-CA"]],
	["Georgisch", ["ka", "ka-GE"]],
	["Deutsch", ["de"]],
	["Deutsch (Schweiz)", ["de-CH"]],
	["Griechisch", ["el"]],
	["Gujarati", ["gu", "gu-IN"]],
	["Hebräisch", ["he"]],
	["Hindi", ["hi"]],
	["Ungarisch", ["hu"]],
	["Indonesisch", ["id"]],
	["Italienisch", ["it"]],
	["Japanisch", ["ja"]],
	["Kannada", ["kn"]],
	["Kasachisch", ["kk", "kk-KZ"]],
	["Koreanisch", ["ko", "ko-KR"]],
	["Lettisch", ["lv"]],
	["Litauisch", ["lt"]],
	["Mazedonisch", ["mk"]],
	["Malaiisch", ["ms"]],
	["Marathi", ["mr"]],
	["Mongolisch", ["mn"]],
	["Nepalesisch", ["ne"]],
	["Norwegisch", ["no"]],
	["Paschtu", ["ps", "ps-AF"]],
	["Persisch", ["fa"]],
	["Polnisch", ["pl"]],
	["Portugiesisch", ["pt", "pt-BR", "pt-PT"]],
	["Punjabi", ["pa", "pa-IN"]],
	["Rumänisch", ["ro"]],
	["Russisch", ["ru"]],
	["Serbisch", ["sr"]],
	["Slowakisch", ["sk"]],
	["Slowenisch", ["sl"]],
	["Spanisch", ["es", "es-419"]],
	["Schwedisch", ["sv", "sv-SE"]],
	["Filipino", ["tl"]],
	["Tamil", ["ta"]],
	["Telugu", ["te"]],
	["Thailändisch", ["th", "th-TH"]],
	["Türkisch", ["tr", "tr-TR"]],
	["Ukrainisch", ["uk"]],
	["Urdu", ["ur"]],
	["Vietnamesisch", ["vi"]],
] as const;

export type DictationLanguage = "multi" | (typeof NOVA_3_LANGUAGES)[number][1][number];

export const DICTATION_LANGUAGES: readonly { code: DictationLanguage; label: string }[] = [
	{ code: "multi", label: "Mehrsprachig" },
	...NOVA_3_LANGUAGES.flatMap(([name, codes]) =>
		codes.map((code, i) => ({ code, label: i === 0 ? name : `${name} (${code})` })),
	).sort((a, b) => a.label.localeCompare(b.label, "de-CH")),
];

/** Batch HTTP engines send a single ISO 639-1 hint, or omit the hint for
 * automatic detection. Regional language/script choices are Deepgram-only;
 * these are generic hints, not a guarantee of every model's capabilities.
 * https://developers.openai.com/api/reference/resources/audio/subresources/transcriptions/methods/create
 * https://console.groq.com/docs/api-reference
 *
 * Keep the persisted language vocabulary unchanged: choosing another engine
 * must not rewrite a saved Deepgram locale. The picker and HTTP request
 * instead use the same projection into the effective hint. */
export function batchDictationLanguageHint(language: DictationLanguage): DictationLanguage | undefined {
	if (language === "multi") return undefined;
	// Every saved locale alias has its base language in the shared catalog.
	return language.split("-")[0] as DictationLanguage;
}

export const BATCH_DICTATION_LANGUAGES: typeof DICTATION_LANGUAGES = [
	{ code: "multi", label: "Automatisch (Sprache erkennen)" },
	...DICTATION_LANGUAGES.filter(({ code }) => code !== "multi" && code === batchDictationLanguageHint(code))
		.map((item) => item.code === "zh" ? { ...item, label: "Chinesisch" } : item)
		.sort((a, b) => a.label.localeCompare(b.label, "de-CH")),
];

export function isDictationLanguage(value: unknown): value is DictationLanguage {
	return DICTATION_LANGUAGES.some(({ code }) => code === value);
}

/** Only language varies. Keep the owner's tuned streaming parameters. */
export function deepgramListenUrl(language: DictationLanguage): string {
	return "wss://api.deepgram.com/v1/listen" +
		"?model=nova-3&encoding=linear16&sample_rate=16000&channels=1" +
		"&smart_format=true&punctuate=true&endpointing=300" +
		`&language=${encodeURIComponent(language)}`;
}
