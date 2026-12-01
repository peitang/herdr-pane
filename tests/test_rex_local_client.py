"""Verify the local terminal renderer uses the selected block and local Unix socket."""
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import unittest
from unittest.mock import patch


HELPER = Path(__file__).resolve().parents[1] / "integrations" / "rex-local" / "attach-local"
SESSION = "session:00000000-0000-4000-8000-000000000001"
BLOCK = "block:00000000-0000-4000-8000-000000000002"


class LocalClientTests(unittest.TestCase):
    def invoke(self, endpoint, current=""):
        args = ["rex-test", "--autostart=false", "server", "status", "--json"]
        reply = subprocess.CompletedProcess(args, 0, json.dumps({"endpoint": endpoint}).encode())
        with patch.dict(os.environ, {"REX_SERVER": "remote", "REX_BLOCK": current,
                                     "HERDR_PANE_REX_CLI": "rex-test"}), \
                patch.object(sys, "argv", [str(HELPER), SESSION, BLOCK]), \
                patch("shutil.which", return_value="/usr/bin/node"), \
                patch("subprocess.run", return_value=reply) as status, patch("os.execv") as execute:
            runpy.run_path(str(HELPER), run_name="__main__")
        self.assertEqual(status.call_args.args[0], args)
        self.assertNotIn("REX_SERVER", status.call_args.kwargs["env"])
        return execute.call_args.args[1]

    def test_uses_exact_ids_and_decodes_local_socket(self):
        args = self.invoke("unix:///tmp/example%20socket")
        self.assertEqual(args[2:], ["--socket", "/tmp/example socket", "--session", SESSION,
                                    "--block", BLOCK])

    def test_nonlocal_endpoint_cannot_be_followed(self):
        for endpoint in ("ssh://example.invalid", "unix://example.invalid/tmp/example"):
            with self.subTest(endpoint=endpoint), self.assertRaisesRegex(SystemExit, "Unix socket"):
                self.invoke(endpoint)

    def test_cannot_attach_to_source_block(self):
        with self.assertRaisesRegex(SystemExit, "目前這一格"):
            self.invoke("unix:///tmp/example", current=BLOCK)


if __name__ == "__main__":
    unittest.main()
