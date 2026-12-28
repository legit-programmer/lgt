const DAY_MS = 86_400_000;

function toDate(value: string | number | Date): Date {
  return value instanceof Date ? value : new Date(value);
}

/** Sidebar-style recency: now, 3m, 2h, Tue, 12 Sep. */
export function relativeTime(value: string | null | undefined, now = Date.now()): string {
  if (!value) return "";
  const date = toDate(value);
  const diff = now - date.getTime();
  if (diff < 60_000) return "now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m`;
  const today = new Date(now);
  if (diff < DAY_MS && today.getDate() === date.getDate()) return `${Math.floor(diff / 3_600_000)}h`;
  if (diff < 6 * DAY_MS) return date.toLocaleDateString(undefined, { weekday: "short" });
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/** Message header time: 14:21. */
export function clockTime(value: string): string {
  return toDate(value).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
}

/** Divider time: today 14:20, yesterday 09:02, 12 Sep 14:20. */
export function dayTime(value: string, now = Date.now()): string {
  const date = toDate(value);
  const today = new Date(now);
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const time = clockTime(value);
  if (date.getTime() >= startOfToday) return `today ${time}`;
  if (date.getTime() >= startOfToday - DAY_MS) return `yesterday ${time}`;
  return `${date.toLocaleDateString(undefined, { day: "numeric", month: "short" })} ${time}`;
}

/** Elapsed time for a running clock: 0:07, 1:04, 12:30, 1:02:03. */
export function clock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}` : `${minutes}:${seconds}`;
}

/** A finished duration: 0.1s, 48s, 1m 52s, 2h 4m. */
export function duration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "";
  if (ms < 50) return "<0.1s";
  if (ms < 1000) return `${(ms / 1000).toFixed(1)}s`;
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)}s`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** Token counts: 812, 12.4k, 1.2M. */
export function tokens(value: number | null | undefined): string {
  if (value === null || value === undefined) return "–";
  if (value < 1000) return String(value);
  if (value < 1_000_000) return `${(value / 1000).toFixed(value < 10_000 ? 1 : 0).replace(/\.0$/, "")}k`;
  return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

/** File sizes: 812 B, 9.4 KB, 3.1 MB. */
export function bytes(value: number | null | undefined): string {
  if (value === null || value === undefined) return "";
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** Sentence case for messages the backend writes in lower case. */
export function sentence(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Markdown as plain words, for previews and excerpts that show one or a few lines without formatting. */
export function plainText(markdown: string): string {
  return markdown
    .replace(/^[ \t]*(?:```|~~~).*$/gm, "")
    .replace(/^[ \t]*(?:-{3,}|(?=.*\|)(?=.*-)[|:\- \t]+)[ \t]*$/gm, "")
    .replace(/^[ \t]*(?:#{1,6}[ \t]+|>[ \t]?)+/gm, "")
    .replace(/^([ \t]*)[-*+][ \t]+(?:\[[ xX]\][ \t]+)?/gm, "$1• ")
    .replace(/^[ \t]*\|(.*?)\|?[ \t]*$/gm, (_, row: string) => row.split("|").map((cell) => cell.trim()).join(" · "))
    .replace(/!?\[([^\]\n]*)\]\([^()\s]*(?:[ \t]+"[^"\n]*")?\)/g, "$1")
    .replace(/(\*\*|__)(?=\S)([^\n]+?)(?<=\S)\1/g, "$2")
    .replace(/(?<![\w*])\*(?=\S)([^*\n]+?)(?<=\S)\*(?![\w*])/g, "$1")
    .replace(/(?<!\w)_(?=\S)([^_\n]+?)(?<=\S)_(?!\w)/g, "$1")
    .replace(/`+/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** A search hit's text from just before its first matching word, so a one-line row shows why it matched. */
export function excerpt(text: string, query: string): string {
  const lower = text.toLowerCase();
  const found = query.toLowerCase().split(/[\s"]+/).filter(Boolean).map((word) => lower.indexOf(word)).filter((at) => at >= 0);
  const first = found.length ? Math.min(...found) : 0;
  if (first <= 32) return text;
  const start = text.indexOf(" ", first - 24) + 1;
  return `…${text.slice(start > 0 && start <= first ? start : first)}`;
}

/** Shorten a path for chips: C:\Users\me\code\lgt -> ~\code\lgt when under home. */
export function shortPath(path: string): string {
  const normalized = path.replace(/\//g, "\\");
  const home = normalized.match(/^[A-Za-z]:\\Users\\[^\\]+/i) ?? normalized.match(/^\\(?:home|Users)\\[^\\]+/);
  if (home && normalized.startsWith(home[0])) {
    const rest = normalized.slice(home[0].length);
    return `~${rest.replace(/\\/g, "/")}` || "~";
  }
  return path;
}

/** Keep both ends of a long path: ~/code/…/apps/desktop. */
export function middleTruncate(text: string, max = 48): string {
  if (text.length <= max) return text;
  const keep = max - 1;
  const head = Math.ceil(keep * 0.4);
  return `${text.slice(0, head)}…${text.slice(text.length - (keep - head))}`;
}

export function displayPath(path: string, max = 48): string {
  return middleTruncate(shortPath(path), max);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Tool rows name files relative to the channel's working directory:
 * C:\Users\me\code\lgt\lgt\app.py -> lgt\app.py, and other paths under home start with ~.
 */
export function relativePaths(text: string, cwd: string | null | undefined): string {
  let out = text;
  const root = cwd?.replace(/[\\/]+$/, "");
  if (root) {
    // Either slash style, any case: Windows paths are case-insensitive.
    const pattern = root.split(/[\\/]+/).map(escapeRegExp).join("[\\\\/]");
    out = out.replace(new RegExp(`${pattern}[\\\\/]`, "gi"), "")
      .replace(new RegExp(`${pattern}(?![\\w.-])`, "gi"), ".");
  }
  return out.replace(/\b[A-Za-z]:[\\/]Users[\\/][^\\/\s"']+/gi, "~");
}
