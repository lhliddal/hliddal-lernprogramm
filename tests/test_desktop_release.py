"""Exercise publication, integrity gates and reruns with a local GitHub CLI double."""
import contextlib
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch


path = Path(__file__).resolve().parents[1] / "scripts" / "desktop-release.py"
spec = importlib.util.spec_from_file_location("desktop_release", path)
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


class Publisher(unittest.TestCase):
    def setUp(self):
        stack = self.enterContext(contextlib.ExitStack())
        stack.enter_context(contextlib.chdir(stack.enter_context(tempfile.TemporaryDirectory())))
        stack.enter_context(patch.dict("os.environ", GITHUB_RUN_NUMBER="12", GITHUB_SHA="a"*40,
                                       GITHUB_REPOSITORY="example/app", GITHUB_EVENT_PATH="push.json"))
        Path("push.json").write_text("{}")
        Path("package.json").write_text('{"version":"0.9.3"}')
        Path("installers").mkdir()
        for name in release.INSTALLERS:
            Path("installers", name).write_bytes(name.encode())
        self.existing = []
        self.assets = [{"name": n, "state": "uploaded", "size": len(n),
                        "digest": "sha256:" + hashlib.sha256(n.encode()).hexdigest()} for n in release.INSTALLERS]
        self.commands = []

        def github(*args):
            self.commands.append(args)
            if args[:2] == ("git", "tag"):
                return ""
            if "--paginate" in args:
                self.assertNotIn("--jq", args)
                return json.dumps([[], self.existing])
            if "draft=true" in args:
                return '{"id":5}'
            if args[-1] == "repos/example/app/releases/5":
                return json.dumps({"assets": self.assets})
            if "PATCH" in args:
                return ""
            self.fail(f"Unexpected command: {args}")

        stack.enter_context(patch.object(release, "output", side_effect=github))
        self.upload = stack.enter_context(patch.object(release.subprocess, "run"))

    def test_publishes_only_after_uploading_and_checking_both_assets(self):
        self.assertEqual(release.release_version(), "0.9.15")
        release.publish()
        self.assertTrue(any("draft=true" in cmd for cmd in self.commands))
        self.upload.assert_called_once()
        self.assertIn("make_latest=true", self.commands[-1])

    def test_slower_older_build_gets_its_own_release(self):
        self.existing.append({"tag_name": "v0.9.16", "draft": False, "prerelease": False})
        release.publish()
        self.assertIn("make_latest=false", self.commands[-1])

    def test_force_push_omits_replaced_history_from_release_notes(self):
        old = "b" * 40
        Path("push.json").write_text(json.dumps({"before": old}))
        self.upload.return_value.returncode = 1  # Not an ancestor of the new tip.
        release.publish()
        create = next(cmd for cmd in self.commands if "draft=true" in cmd)
        self.assertNotIn(old, " ".join(create))
        self.assertIn("/commit/" + "a" * 40, " ".join(create))

    def test_retry_resumes_own_draft_and_leaves_existing_publication_alone(self):
        self.existing.append({"tag_name": "v0.9.15", "id": 5, "target_commitish": "a"*40,
                              "draft": True, "prerelease": False})
        release.publish()
        self.upload.assert_called_once()
        self.assertFalse(any("draft=true" in cmd for cmd in self.commands))
        self.existing[0]["draft"] = False
        self.commands.clear()
        self.upload.reset_mock()
        release.publish()
        self.upload.assert_not_called()
        self.assertFalse(any("PATCH" in cmd for cmd in self.commands))

    def test_corrupt_upload_keeps_current_latest(self):
        self.assets[1]["digest"] = "sha256:wrong"
        with self.assertRaisesRegex(ValueError, "Upload verification failed"):
            release.publish()
        self.assertFalse(any("PATCH" in cmd for cmd in self.commands))


if __name__ == "__main__":
    unittest.main()
