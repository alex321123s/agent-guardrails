import os, sys, unittest
os.environ["MAILGUARD_NO_NOTIFY"] = "1"
import tempfile
os.environ.setdefault("MAILGUARD_LOG", os.path.join(tempfile.mkdtemp(), "mailguard.log"))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mailguard as g
from email.message import EmailMessage
from email import policy
from email.parser import BytesParser

# exact shape the Gmail connector produced on 2026-11-13
G = "https://www." + "google.com/url?q=https://example.org&source=gmail&ust=1794648209935000&sa=E"
GH = G.replace("&", "&amp;")


def msg(plain, html):
    m = EmailMessage(); m["To"] = "x@example.org"; m["Subject"] = "Application test"
    m.set_content(plain); m.add_alternative(html, subtype="html"); return m


class T(unittest.TestCase):
    def test_unwrap_plain(self):
        self.assertEqual(g.unwrap(f"Website: {G}\n"), "Website: https://example.org\n")
        self.assertEqual(g.unwrap(f"Siehe {G}."), "Siehe https://example.org.")

    def test_unwrap_html_href_and_text(self):
        h = f'<a href="{GH}">https://example.org</a> und {GH}<br/>'
        self.assertEqual(g.unwrap(h), '<a href="https://example.org">https://example.org</a> und https://example.org<br/>')

    def test_unwrap_encoded_target_and_url_param(self):
        self.assertEqual(g.unwrap("https://www.google.de/url?sa=t&url=https%3A%2F%2Fexample.org%2Fcv%3Fa%3D1%26b%3D2&usg=x"),
                         "https://example.org/cv?a=1&b=2")

    def test_unwrap_leaves_other_links(self):
        s = "https://www.google.com/maps?q=Duesseldorf https://example.org"
        self.assertEqual(g.unwrap(s), s)

    def test_guard_refuses_both_parts(self):
        m = msg(f"Website: {G}\n", f'<p><a href="{GH}">https://example.org</a></p>')
        with self.assertRaises(g.Refused) as e:
            g.guard(m, "test")
        self.assertIn("text/plain", str(e.exception)); self.assertIn("text/html", str(e.exception))

    def test_guard_raw_bytes_quoted_printable(self):
        m = msg("y" * 60 + f" {G}\n", f"<p>{GH}</p>")  # QP soft line breaks split the URL in the raw bytes
        with self.assertRaises(g.Refused):
            g.guard(m.as_bytes(), "raw")

    def test_clean_then_guard_passes_after_roundtrip(self):
        m = msg(f"Regards, Website: {G}\n", f'<p>Regards <a href="{GH}">https://example.org</a></p>')
        self.assertEqual(g.clean_message(m), 2)
        m2 = BytesParser(policy=policy.default).parsebytes(m.as_bytes())
        g.guard(m2, "clean")
        self.assertIn("Regards, Website: https://example.org", m2.get_body(("plain",)).get_content())
        self.assertIn('href="https://example.org"', m2.get_body(("html",)).get_content())

    def test_clean_keeps_attachment(self):
        m = msg(f"{G}\n", f"<p>{GH}</p>")
        m.add_attachment(b"%PDF-1.4", maintype="application", subtype="pdf", filename="cv.pdf")
        g.clean_message(m); g.guard(m, "att")
        self.assertEqual([p.get_filename() for p in m.iter_attachments()], ["cv.pdf"])

    def test_clean_plain_only(self):
        m = EmailMessage(); m.set_content(f"Site {G}\n")
        g.clean_message(m); g.guard(m, "p")

    def test_notify_command_gets_json(self):
        import tempfile, json as j
        d = tempfile.mkdtemp(); out = os.path.join(d, "n.json")
        os.environ["MAILGUARD_NOTIFY_CMD"] = f"{sys.executable} -c \"import sys; open('{out}','w').write(sys.stdin.read())\""
        try:
            self.assertIsNone(g.notify("s", "t"))
            self.assertEqual(j.load(open(out)), {"subject": "s", "text": "t"})
        finally:
            del os.environ["MAILGUARD_NOTIFY_CMD"]

if __name__ == "__main__":
    unittest.main()
