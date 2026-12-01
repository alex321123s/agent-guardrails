// Shared credential scrubber for scripts and services (Node). Python twin: redact.py (same patterns).
// Use it on anything that may reach a log, a task result or a terminal: API errors (Meta's Graph API echoes
// tokens back, e.g. "Malformed access token EAA…"), request URLs, raw responses.
import { format } from "node:util";

export const MARK = "[redacted]";

// Secret-looking names in key=value / "key": "value" / key: value (also inside escaped JSON).
const NAMES = String.raw`[\w-]*(?:token|secret|password|passwd|api[_-]?key|apikey|psk|cookie|appsecret_proof|signature|credential)`;
const RULES = [
  // Authorization / Proxy-Authorization headers, any scheme
  [new RegExp(String.raw`\b((?:proxy-)?authorization\\?["']?\s*[:=]\s*\\?["']?)(?:(?:Bearer|Basic|OAuth|Token|Bot)\s+)?[^\s"'\\,;]+`, "gi"), `$1${MARK}`],
  [/\b(Bearer|OAuth)\s+[A-Za-z0-9._~+/=-]{8,}/g, `$1 ${MARK}`],
  [new RegExp(String.raw`\b(${NAMES})(\\?["']?\s*[:=]\s*\\?["']?)(?!\[redacted\])[^\s"'&,;<>\\]{6,}`, "gi"), `$1$2${MARK}`],
  // prose echoes: "Malformed access token XYZ", "refresh token: XYZ"
  [/\b((?:access|refresh|bearer|id)[ _-]token:?\s+)(?!\[redacted\])[A-Za-z0-9._|~+/=-]{16,}/gi, `$1${MARK}`],
  // known token shapes: Meta (EAA…, IGAA/IGQV…, THAA/THQV…), Google, Anthropic/OpenAI, Resend, GitHub, Slack, AWS, JWT
  [/\b(?:EAA[A-Za-z0-9]{20,}|IG(?:AA|QV)[A-Za-z0-9_-]{20,}|TH(?:AA|QV)[A-Za-z0-9_-]{20,}|ya29\.[A-Za-z0-9._-]{20,}|1\/\/0[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{35}|sk-(?:ant-)?[A-Za-z0-9_-]{12,}|re_[A-Za-z0-9_]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+)/g, MARK],
  [/\b[a-f0-9]{48,}\b/gi, MARK],
  // any other long random-looking string (48+ chars with upper, lower and digits)
  [/(?<![A-Za-z0-9_\/+.-])(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*[0-9])[A-Za-z0-9_-]{48,}(?![A-Za-z0-9_\/+.=-])/g, MARK],
];

export function redact(s) {
  let out = String(s ?? "");
  for (const [re, to] of RULES) out = out.replace(re, to);
  return out;
}

// Error -> safe one-line message (message + API body if the error carries one).
export function redactError(e) {
  const body = e?.response?.data ?? e?.body ?? e?.cause?.message;
  return redact(`${e?.message ?? e}${body ? ` ${typeof body === "string" ? body : JSON.stringify(body)}` : ""}`);
}

// Scrub everything this process prints through console.* (call once at the top of a script).
export function guardConsole() {
  for (const m of ["log", "info", "warn", "error", "debug"]) {
    const orig = console[m].bind(console);
    console[m] = (...a) => orig(redact(format(...a)));
  }
  process.on("uncaughtException", (e) => { console.error("ERR", redactError(e)); process.exit(1); });
  process.on("unhandledRejection", (e) => { console.error("ERR", redactError(e)); process.exit(1); });
}
