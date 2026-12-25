/* Update notice for published installers. The packages carry no Developer ID,
 * so nothing is downloaded or installed here. The learner gets a link to the
 * installer of the newest complete GitHub release. */
const fs = require("node:fs");
const path = require("node:path");

// Same names as scripts/desktop-release.py, which publishes only complete pairs.
const INSTALLERS = {
	darwin: "Hliddal-Lernprogramm-macOS-arm64.dmg",
	win32: "Hliddal-Lernprogramm-Windows-x64.exe",
};
// Every push to main publishes a version. "Später" therefore pauses all
// notices for a week instead of hiding only one version.
const SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 10_000;

function parts(version) {
	const match = /^(\d{1,9})\.(\d{1,9})\.(\d{1,9})$/.exec(version);
	return match && match.slice(1).map(Number);
}

function isNewer(candidate, current) {
	const a = parts(candidate), b = parts(current);
	if (!a || !b) return false;
	const i = a.findIndex((part, index) => part !== b[index]);
	return i !== -1 && a[i] > b[i];
}

function createReleaseUpdates({ repository, version, platform, profile, fetchImpl = fetch, now = Date.now }) {
	const snoozeFile = path.join(profile, "update-notice.json");
	return {
		/** The newer version with its installer, or null. Throws when GitHub
		 * is unreachable or answers unexpectedly. */
		async find() {
			// The redirect names the newest tag. Unlike the REST API it has no
			// hourly limit shared by everyone behind the same campus address.
			const response = await fetchImpl(`${repository}/releases/latest`, {
				method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS),
			});
			const prefix = `${repository}/releases/tag/v`;
			const location = response.headers.get("location") ?? "";
			const latest = location.startsWith(prefix) ? location.slice(prefix.length) : "";
			if (!parts(latest)) throw new Error(`no release version in the GitHub response (${response.status})`);
			const installer = INSTALLERS[platform];
			if (!installer || !isNewer(latest, version)) return null;
			return { version: latest, url: `${repository}/releases/download/v${latest}/${installer}` };
		},
		snoozed() {
			try {
				const { until } = JSON.parse(fs.readFileSync(snoozeFile, "utf8"));
				// A clock that was once wrong must not silence notices for years.
				return until > now() && until <= now() + SNOOZE_MS;
			} catch {
				return false;
			}
		},
		snooze() {
			fs.writeFileSync(snoozeFile, JSON.stringify({ until: now() + SNOOZE_MS }));
		},
	};
}

module.exports = { INSTALLERS, createReleaseUpdates, isNewer };
