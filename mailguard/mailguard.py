"""mailguard: keep Google click-tracking redirects out of outgoing emails.
Cause (observed 2026-11-13): when a draft is created through Gmail by an AI connector, every link in it can come back
rewritten to https://www.google.com/url?q=<target>&source=gmail&ust=<now+24h>&sa=E, in text/plain AND text/html.
unwrap(text) turns those back into the target; clean_message(msg) repairs all text parts of an EmailMessage;
guard(msg_or_bytes, context) refuses (raises Refused), logs loudly and optionally notifies if any google.com/url is left.
Use from any script that creates, edits or sends emails:
    sys.path.insert(0, "/path/to/mailguard"); import mailguard
    mailguard.clean_message(msg); mailguard.guard(msg, "who/what")   # before every save / send
Settings (environment): MAILGUARD_LOG = log file (default ~/.local/state/mailguard.log);
MAILGUARD_NOTIFY_CMD = command that gets {"subject","text"} as JSON on stdin (optional); MAILGUARD_NO_NOTIFY=1 turns it off."""
import os, re, json, shlex, time, subprocess, urllib.parse
from email import policy
from email.parser import BytesParser

LOG = os.environ.get("MAILGUARD_LOG") or os.path.expanduser("~/.local/state/mailguard.log")
ANY = re.compile(r"google\.[a-z.]{2,12}/url\?", re.I)
REDIR = re.compile(r"https?://(?:www\.)?google\.[a-z.]{2,12}/url\?[^\s\"'<>]*", re.I)


class Refused(Exception):
    pass


def _target(u):
    qs = urllib.parse.parse_qs(urllib.parse.urlsplit(u.replace("&amp;", "&")).query)
    t = (qs.get("q") or qs.get("url") or [""])[0]
    return t if re.match(r"https?://", t) else None


def unwrap(text):
    """Replace every google.com/url?q=TARGET... with TARGET (HTML-escaped & handled)."""
    def rep(m):
        u, tail = m.group(0), ""
        while u and u[-1] in ".,;:!?)]":  # sentence punctuation after a bare URL
            tail = u[-1] + tail
            u = u[:-1]
        t = _target(u)
        if t is None:
            return m.group(0)
        if "&amp;" in u:  # inside HTML: keep the target HTML-safe
            t = t.replace("&", "&amp;")
        return t + tail
    return REDIR.sub(rep, text)


def _text_parts(msg):
    for p in msg.walk():
        if p.get_content_maintype() == "text" and not p.get_filename():
            yield p


def find(msg):
    """[(part, snippet)] for every google redirect left in any text part or header."""
    if isinstance(msg, (bytes, bytearray)):
        msg = BytesParser(policy=policy.default).parsebytes(msg)
    hits = []
    for p in _text_parts(msg):
        m = ANY.search(p.get_content())
        if m:
            hits.append((p.get_content_type(), m.group(0)))
    hits += [(f"header {k}", str(v)[:60]) for k, v in msg.items() if ANY.search(str(v))]
    return hits


def clean_message(msg):
    """Unwrap redirects in every text part in place. Returns the number of parts changed."""
    n = 0
    for p in _text_parts(msg):
        c = p.get_content()
        new = unwrap(c)
        if new != c:
            p.set_content(new, subtype=p.get_content_subtype(), charset="utf-8", cte="quoted-printable")
            n += 1
    return n


def notify(subject, text):
    """Runs MAILGUARD_NOTIFY_CMD with {"subject","text"} on stdin. Returns None or an error string."""
    cmd = os.environ.get("MAILGUARD_NOTIFY_CMD")
    if not cmd:
        return None
    try:
        r = subprocess.run(shlex.split(cmd), input=json.dumps({"subject": subject, "text": text}),
                           text=True, capture_output=True, timeout=60)
        return None if r.returncode == 0 else (r.stderr.strip()[:120] or f"exit {r.returncode}")
    except Exception as e:
        return f"notify failed: {type(e).__name__}"


def guard(msg, context, notify=True):
    """Raise Refused if any google redirect is in msg (EmailMessage or raw bytes). Logs + notifies first."""
    hits = find(msg)
    if not hits:
        return
    line = time.strftime("%F %T ") + f"REFUSED {context}: google.com/url redirect in {', '.join(h[0] for h in hits)} ({hits[0][1]})"
    try:
        os.makedirs(os.path.dirname(LOG), exist_ok=True)
        fd = os.open(LOG, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
        with os.fdopen(fd, "a") as f:
            f.write(line + "\n")
    except OSError:
        pass
    print("!!! " + line, flush=True)
    if notify and not os.environ.get("MAILGUARD_NO_NOTIFY"):
        err = notify("Email blocked: Google redirect link in draft",
                     line + "\n\nNothing was sent or saved. Cause: links in the draft were rewritten to google.com/url "
                     f"redirects. Log: {LOG}")
        if err:
            print("!!! notify: " + err, flush=True)
    raise Refused(line)
