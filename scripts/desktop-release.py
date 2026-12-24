"""Version and publish the desktop installers from a main push. Uses the GitHub CLI."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys


INSTALLERS = ("Hliddal-Lernprogramm-macOS-arm64.dmg", "Hliddal-Lernprogramm-Windows-x64.exe")


def version_parts(version):
    if not re.fullmatch(r"(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)", version):
        raise ValueError(f"Expected a stable three-part version, got {version!r}")
    return tuple(map(int, version.split(".")))


def release_version():
    major, minor, patch = version_parts(json.loads(Path("package.json").read_text(encoding="utf-8"))["version"])
    # The number is unique per workflow run and unchanged on retries.
    number = int(os.environ["GITHUB_RUN_NUMBER"])
    if number < 1:
        raise ValueError("Invalid workflow run number")
    return f"{major}.{minor}.{patch + number}"


def output(*args):
    return subprocess.check_output(args, text=True).strip()


def publish():
    tag = "v" + release_version()
    sha = os.environ["GITHUB_SHA"]
    repo = os.environ["GITHUB_REPOSITORY"]
    endpoint = f"repos/{repo}/releases"
    directory = Path("installers")
    if set(p.name for p in directory.iterdir()) != set(INSTALLERS):
        raise ValueError("Expected exactly the macOS and Windows installers")

    # Refuse to attach installers to any existing tag pointing elsewhere.
    ref = f"refs/tags/{tag}"
    if output("git", "tag", "--list", tag) and output("git", "rev-parse", f"{ref}^{{commit}}") != sha:
        raise ValueError(f"Existing tag {tag} belongs to another commit")

    pages = json.loads(output("gh", "api", "--paginate", "--slurp", endpoint + "?per_page=100"))
    releases = [release for page in pages for release in page]
    matches = [r for r in releases if r["tag_name"] == tag]
    if len(matches) > 1:
        raise ValueError(f"Multiple releases for {tag}")
    if matches:
        release = matches[0]
        if release["target_commitish"] != sha:
            raise ValueError(f"Existing release {tag} belongs to another commit")
        if not release["draft"]:
            print(f"{tag} was already published for this commit.")
            return
    else:
        # Keep a partial upload private on failure. Retries reuse this exact draft.
        changes = f"https://github.com/{repo}/commit/{sha}"
        # A force push can replace private history. Keep its old tip out of job logs.
        event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text(encoding="utf-8"))
        before = event.get("before", "")
        if (re.fullmatch("[0-9a-f]{40}", before) and before != "0" * 40
                and subprocess.run(["git", "merge-base", "--is-ancestor", before, sha],
                                   stderr=subprocess.DEVNULL).returncode == 0):
            changes = f"https://github.com/{repo}/compare/{before}...{sha}"
        release = json.loads(output("gh", "api", endpoint, "-f", f"tag_name={tag}",
                                    "-f", f"target_commitish={sha}", "-F", "draft=true",
                                    "-f", f"name=Hliddal Lernprogramm {tag[1:]}",
                                    "-f", f"body=[Änderungen in dieser Version]({changes})",
                                    "-F", "generate_release_notes=true"))

    files = [directory / name for name in INSTALLERS]
    subprocess.run(["gh", "release", "upload", tag, *files, "--clobber"], check=True)
    release_url = f'{endpoint}/{release["id"]}'
    uploaded = json.loads(output("gh", "api", release_url))["assets"]
    if sorted(a["name"] for a in uploaded) != sorted(INSTALLERS):
        raise ValueError("Unexpected or missing release assets")
    for asset in uploaded:
        path = directory / asset["name"]
        with path.open("rb") as installer:
            digest = "sha256:" + hashlib.file_digest(installer, "sha256").hexdigest()
        if (asset["state"] != "uploaded" or asset["size"] != path.stat().st_size
                or asset["size"] == 0 or asset["digest"] != digest):
            raise ValueError(f"Upload verification failed for {path.name}")

    # An older push can finish building later. Keep its complete release
    # downloadable without replacing a newer working version as Latest.
    version = version_parts(tag[1:])
    newer = any(not r["draft"] and not r["prerelease"]
                and re.fullmatch(r"v\d+\.\d+\.\d+", r["tag_name"])
                and version_parts(r["tag_name"][1:]) > version for r in releases)
    output("gh", "api", "--method", "PATCH", release_url, "-F", "draft=false",
           "-f", "make_latest=" + ("false" if newer else "true"), "--silent")
    print(f"Published {tag} for {sha}.")


if __name__ == "__main__":
    if sys.argv[1:] == ["version"]:
        # Machine output also used by Git Bash on Windows; avoid trailing CRLF.
        sys.stdout.write(release_version())
    elif sys.argv[1:] == ["publish"]:
        publish()
    else:
        sys.exit("Usage: desktop-release.py version | publish")
