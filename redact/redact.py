"""Shared credential scrubber for scripts (Python). Node twin: redact.mjs (same patterns).

    sys.path.insert(0, "/path/to/redact"); import redact
    redact.redact(text)      # -> text with tokens replaced by [redacted]
    redact.install()         # scrub everything this process writes to stdout/stderr (incl. tracebacks)
CLI filter: `some-command 2>&1 | /path/to/redact/redact`
"""
import re
import sys

MARK = "[redacted]"
_NAMES = r"[\w-]*(?:token|secret|password|passwd|api[_-]?key|apikey|psk|cookie|appsecret_proof|signature|credential)"
_RULES = [
    (re.compile(r"""\b((?:proxy-)?authorization\\?["']?\s*[:=]\s*\\?["']?)(?:(?:Bearer|Basic|OAuth|Token|Bot)\s+)?[^\s"'\\,;]+""", re.I), r"\1" + MARK),
    (re.compile(r"\b(Bearer|OAuth)\s+[A-Za-z0-9._~+/=-]{8,}"), r"\1 " + MARK),
    (re.compile(r"""\b(""" + _NAMES + r""")(\\?["']?\s*[:=]\s*\\?["']?)(?!\[redacted\])[^\s"'&,;<>\\]{6,}""", re.I), r"\1\2" + MARK),
    (re.compile(r"\b((?:access|refresh|bearer|id)[ _-]token:?\s+)(?!\[redacted\])[A-Za-z0-9._|~+/=-]{16,}", re.I), r"\1" + MARK),
    (re.compile(r"\b(?:EAA[A-Za-z0-9]{20,}|IG(?:AA|QV)[A-Za-z0-9_-]{20,}|TH(?:AA|QV)[A-Za-z0-9_-]{20,}|ya29\.[A-Za-z0-9._-]{20,}"
                r"|1//0[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{35}|sk-(?:ant-)?[A-Za-z0-9_-]{12,}|re_[A-Za-z0-9_]{16,}|gh[pousr]_[A-Za-z0-9]{20,}"
                r"|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+)"), MARK),
    (re.compile(r"\b[a-f0-9]{48,}\b", re.I), MARK),
    (re.compile(r"(?<![A-Za-z0-9_/+.-])(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*[0-9])[A-Za-z0-9_-]{48,}(?![A-Za-z0-9_/+.=-])"), MARK),
]


def redact(s):
    out = "" if s is None else str(s)
    for rx, to in _RULES:
        out = rx.sub(to, out)
    return out


class _Stream:
    """Line-buffering wrapper: secrets split across write() calls are still caught per line."""

    def __init__(self, inner):
        self._inner, self._buf = inner, ""

    def write(self, s):
        self._buf += s
        if "\n" in self._buf:
            head, self._buf = self._buf.rsplit("\n", 1)
            self._inner.write(redact(head) + "\n")
        return len(s)

    def flush(self):
        if self._buf:
            self._inner.write(redact(self._buf))
            self._buf = ""
        self._inner.flush()

    def __getattr__(self, name):
        return getattr(self._inner, name)


def install():
    if not isinstance(sys.stdout, _Stream):
        sys.stdout, sys.stderr = _Stream(sys.stdout), _Stream(sys.stderr)
        import atexit
        atexit.register(lambda: (sys.stdout.flush(), sys.stderr.flush()))


if __name__ == "__main__":
    for line in sys.stdin:
        sys.stdout.write(redact(line))
        sys.stdout.flush()
