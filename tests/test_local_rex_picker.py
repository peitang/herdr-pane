"""Local Rex inventory and selection regressions."""
import io
import os
import unittest
from unittest.mock import patch

import herdr_pane as app


SESSION = "session:00000000-0000-4000-8000-000000000001"
BLOCK = "block:00000000-0000-4000-8000-000000000001"
CALLER = "block:00000000-0000-4000-8000-000000000002"


class Terminal(io.StringIO):
    def isatty(self):
        return True


def snapshot(*blocks):
    return [{"session_id": SESSION, "label": "review", "blocks": list(blocks)}]


def block(identifier, flavor="com.superlogical.terminal.shell"):
    return {"block_id": identifier, "label": "shell", "flavor": flavor}


class LocalRexTests(unittest.TestCase):
    def test_filters_non_shell_blocks_and_inherited_caller(self):
        rows = app.parse_rex_sessions(snapshot(block(BLOCK), block(CALLER),
                                              block("other", "forward")), CALLER)
        self.assertEqual([(r.session_id, r.block_id) for r in rows], [(SESSION, BLOCK)])

    def test_explicit_rex_does_not_require_herdr_and_attaches_using_ids(self):
        with patch.object(app, "caller_pids", return_value={42}), \
             patch.object(app, "find_herdr", side_effect=AssertionError("used Herdr")), \
             patch.object(app, "find_rex", return_value="/bin/rex"), \
             patch.object(app, "QueryRunner") as runner, \
             patch.object(app, "find_rex_helper", return_value="/helper"), \
             patch.object(app, "interactive_run", return_value=0) as attach, \
             patch.object(app.sys, "stdin", Terminal()), patch.object(app.sys, "stdout", Terminal()), \
             patch.dict(os.environ, {"REX_SERVER": "ssh://another-host"}), \
             patch("builtins.input", return_value="1"):
            runner.return_value.side_effect = [snapshot(block(BLOCK)), snapshot(block(BLOCK)), {"child": {"pid": 987654321}}]
            self.assertEqual(app.main(["--backend", "rex"]), 0)
            args, kwargs = runner.call_args
            self.assertNotIn("REX_SERVER", kwargs["env"])
            self.assertIn("--autostart=false", runner.return_value.call_args.args[0])
            self.assertEqual(runner.return_value.call_args.args[0][-5:], ["-s", SESSION, "-b", BLOCK, "process"])
            attach.assert_called_once_with(["/helper", SESSION, BLOCK])

    def test_checks_actual_calling_process_even_with_an_unrelated_inherited_block(self):
        query = lambda args: {"child": {"pid": os.getpid()}}
        target = app.parse_rex_sessions(snapshot(block(BLOCK)), "")[0]
        with patch.object(app, "caller_pids", return_value={os.getpid()}), \
             patch.dict(os.environ, {"REX_BLOCK": CALLER}), self.assertRaises(app.PaneError):
            app.check_rex_caller(target, query)

    def test_missing_or_malformed_session_is_not_a_valid_empty_list(self):
        for reply in (None, {}, [None], [{"session_id": SESSION, "blocks": {}}]):
            with self.subTest(reply=reply), self.assertRaises(app.PaneError):
                app.parse_rex_sessions(reply, "")


if __name__ == "__main__":
    unittest.main()
