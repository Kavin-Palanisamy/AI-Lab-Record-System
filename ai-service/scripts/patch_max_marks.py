"""Patch 4 (run from the project root): full mark per experiment is 75, not 10.
- contents_parser.py: DEFAULT_MAX_MARKS = 75.0 used by parse_contents() and the command line.
- two tests that expected 18 and 69 to be rejected now expect them to be accepted."""


def patch(path, swaps):
    src = open(path, encoding="utf-8").read()
    for old, new in swaps:
        assert src.count(old) == 1, f"{path}: expected exactly 1 match for {old[:70]!r}, found {src.count(old)}"
        src = src.replace(old, new)
    open(path, "w", encoding="utf-8").write(src)
    print("patched OK:", path)


patch("ai-service/app/verification/contents_parser.py", [
    (r'''ROW_START_RE = re.compile(r"^\W{0,2}(\d{1,2})\s*\)")  # '2)' at the start of a line''',
     r'''ROW_START_RE = re.compile(r"^\W{0,2}(\d{1,2})\s*\)")  # '2)' at the start of a line
DEFAULT_MAX_MARKS = 75.0  # full mark per experiment (confirmed by the user)'''),
    ("    max_marks: float = 10.0,\n", "    max_marks: float = DEFAULT_MAX_MARKS,\n"),
    ("max_marks = float(sys.argv[3]) if len(sys.argv) > 3 else 10.0",
     "max_marks = float(sys.argv[3]) if len(sys.argv) > 3 else DEFAULT_MAX_MARKS"),
])

patch("ai-service/tests/test_contents_real_geometry.py", [
    ("self.assertIsNone(self.res.rows[2].marks)", "self.assertEqual(self.res.rows[2].marks, 18.0)"),
    ("self.assertIsNone(self.res.rows[3].marks)", "self.assertEqual(self.res.rows[3].marks, 69.0)"),
])

patch("ai-service/tests/test_contents_real_run2.py", [
    ("target_exp_no=3, max_marks=20)", "target_exp_no=3)"),
    ("self.assertIsNone(self.rows[4].marks)  # 69 is above even 20 -> not accepted",
     "self.assertEqual(self.rows[4].marks, 69.0)  # valid: full mark is 75"),
])
