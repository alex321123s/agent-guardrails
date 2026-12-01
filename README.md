# agent-guardrails

Three small tools I use to keep AI coding agents (and myself) honest on a self-hosted Linux server.
Each one is a few hundred lines, has no network service of its own and runs on its own.

| Tool | What it does | Language |
|---|---|---|
| [`click-path/`](click-path/) | Proves a web feature can be reached by **real clicks from the start page**, at desktop and phone size, with screenshots. Optional privacy-cleaned screenshots. | Node + Playwright |
| [`redact/`](redact/) | Scrubs tokens, passwords and API keys out of logs, errors and terminal output. Same rules in Node, Python and as a shell filter. | Node, Python |
| [`mailguard/`](mailguard/) | Repairs and blocks emails whose links were rewritten into `google.com/url?q=…` tracking redirects. | Python |

## Why they exist

- **click-path**: an agent saying "done" after a unit test or an API call is not the same as a user being able to click
  to the feature. The rule on my server is "done means clickable": a UI task is only done after a headless browser
  reached the feature from the start page by real clicks (no `goto`, no forced clicks), at two viewport sizes.
  Clicks on buttons that look destructive ("delete", "send", "buy", …) are refused unless explicitly allowed.
- **redact**: some APIs echo tokens back in error messages (Meta's Graph API does: `Malformed access token EAA…`).
  Anything that may land in a log or an agent transcript goes through `redact` first.
- **mailguard**: drafts created through a Gmail connector came back with every link rewritten to a Google redirect.
  That looks like phishing to the recipient. mailguard unwraps them and refuses to save or send if any are left.

## Usage

### click-path

Needs Node 20+ and a local Chrome/Chromium (`CLICK_PATH_CHROME`, default `/usr/bin/google-chrome`).

```sh
cd click-path && npm install
cat > spec.json <<'JSON'
{"name":"docs","start":"https://example.com/","steps":[{"click":"text=More information"},{"expect":"h1"}]}
JSON
node click-path.mjs spec.json          # exit 0 = passed at desktop and phone size
```

Screenshots and `result.json` go to `$CLICK_PATH_OUT` (default `~/click-path-runs/<name>/<time>/`).
All step types (click, expect, hover, focus, type, touch gestures, print to PDF, popups, clipboard, downloads,
privacy `capture`) are documented in the header of [`click-path.mjs`](click-path/click-path.mjs).
The privacy cleaner's labels are in German (`E-Mail-Adresse`, `Dateipfad`, …) because that is what my reports use.

### redact

```sh
some-command 2>&1 | redact/redact                      # shell filter
```
```js
import { redact, guardConsole } from "./redact/redact.mjs";
guardConsole();                                         // every console.* line is scrubbed
```
```python
import redact; redact.install()                         # stdout/stderr scrubbed, tracebacks included
```

It is pattern based: it catches common token shapes and `key=value` pairs with secret-looking names.
It is a safety net, not a guarantee.

### mailguard

```python
import mailguard
mailguard.clean_message(msg)          # unwrap redirects in every text part of an EmailMessage
mailguard.guard(msg, "my-script")     # raises mailguard.Refused if any are left
```

Environment: `MAILGUARD_LOG` (default `~/.local/state/mailguard.log`), `MAILGUARD_NOTIFY_CMD` (optional command
that gets `{"subject","text"}` as JSON on stdin when something is blocked), `MAILGUARD_NO_NOTIFY=1`.

## Tests

```sh
(cd click-path && npm install && node --test click-path.test.mjs)   # real headless Chrome against a local fixture site
(cd redact && node --test redact.test.mjs)                          # Node, Python twin and CLI on the same cases
(cd mailguard && python3 mailguard.test.py)
```

All test secrets are fake values built for the tests.

## Status

These are working tools I use every day, copied out of a private setup and cleaned up for publishing.
They are not packaged for npm or PyPI and there is no promise of a stable API. Issues and pull requests are welcome,
but answers may be slow.

## How this was built

Written together with Claude (Anthropic's coding agent) on my own server: I set the rules and the design and
reviewed the results; much of the code was typed by the agent. This repository starts with a fresh history.

## License

MIT, see [LICENSE](LICENSE). Dependency: `playwright-core` (Apache-2.0), installed via npm, not bundled.

---

**Kurz auf Deutsch:** Drei kleine Werkzeuge aus meinem Server-Alltag mit KI-Agenten: `click-path` prüft, ob eine
Funktion wirklich per Klick von der Startseite erreichbar ist (Desktop und Handy, mit Screenshots), `redact` entfernt
Tokens und Passwörter aus Logs, `mailguard` verhindert Google-Redirect-Links in E-Mails. MIT-Lizenz.
