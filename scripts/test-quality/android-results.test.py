import importlib.util
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("android_results", Path(__file__).with_name("android-results.py"))
results = importlib.util.module_from_spec(spec)
spec.loader.exec_module(results)


class AndroidReports(unittest.TestCase):
    def test_rejects_unsuccessful_or_inconsistent_reports(self):
        cases = [None, "<testsuite tests='0'/>",
                 "<testsuite tests='1' skipped='1'><testcase><skipped/></testcase></testsuite>",
                 "<testsuite tests='1' failures='1'><testcase><failure/></testcase></testsuite>",
                 "<testsuite tests='1' errors='1'><testcase><error/></testcase></testsuite>",
                 "<testsuite tests='2'><testcase/></testsuite>",
                 "<testsuite tests='1'><testcase><failure/></testcase></testsuite>",
                 "<testsuites/>", "<broken"]
        for content in cases:
            with self.subTest(content=content), tempfile.TemporaryDirectory() as directory:
                if content is not None:
                    Path(directory, "TEST-example.xml").write_text(content)
                with self.assertRaises((ValueError, results.ET.ParseError)):
                    results.summarize(directory)

    def test_counts_only_executed_tests_across_files(self):
        with tempfile.TemporaryDirectory() as directory:
            Path(directory, "TEST-one.xml").write_text(
                "<testsuite tests='2' skipped='1'><testcase/><testcase><skipped message='device'/></testcase></testsuite>")
            Path(directory, "TEST-two.xml").write_text("<testsuite tests='1'><testcase/></testsuite>")
            self.assertEqual(results.summarize(directory),
                             dict(tests=3, executed=2, skipped=1, failures=0, errors=0, files=2))


if __name__ == "__main__":
    unittest.main()
