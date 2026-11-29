/**
 * Shared configuration for pi-web-tools.
 *
 * Secrets never live in this repository. Keys resolve from the environment
 * first, then from a 0600 file under the Pi agent directory.
 */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** User agent used for outbound requests. */
export const USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

/** Pi's config directory, honouring PI_CODING_AGENT_DIR. */
export function agentDir(): string {
  return process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
}

/** Path of the 0600 Exa key file. */
export function exaKeyPath(): string {
  return join(agentDir(), "secrets", "exa.key");
}

/** Resolve the Exa API key, or undefined when not configured. */
export function resolveExaKey(): string | undefined {
  const fromEnv = process.env.EXA_API_KEY?.trim();
  if (fromEnv) return fromEnv;
  try {
    const fromFile = readFileSync(exaKeyPath(), "utf8").trim();
    return fromFile || undefined;
  } catch {
    return undefined;
  }
}

/** Human-readable instructions when the key is missing. */
export function missingExaKeyMessage(): string {
  return [
    "Exa API key not configured. Either:",
    "  export EXA_API_KEY=<key>",
    `  or write the key to ${exaKeyPath()} and chmod 600 it`,
  ].join("\n");
}

/** Google Programmable Search engine ids (not secrets — they are public ids). */
export const CSE_DOCS_CX = (
  process.env.PI_WEB_CSE_DOCS || readHostSettings().cseDocs || "530eb536b908442e0"
).trim();
export const CSE_SCIENCE_CX = (
  process.env.PI_WEB_CSE_SCIENCE || readHostSettings().cseScience || "55f6c8249652248cd"
).trim();

/** Per-host settings, read from <agentDir>/web-tools.json (never secrets). */
export type HostSettings = {
  searxngUrl?: string;
  cseDocs?: string;
  cseScience?: string;
};

function readHostSettings(): HostSettings {
  try {
    const raw = readFileSync(join(agentDir(), "web-tools.json"), "utf8");
    const parsed = JSON.parse(raw) as HostSettings;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Optional SearXNG base URL (LAN hosts only).
 *
 * Resolution order: PI_WEB_SEARXNG_URL, then `searxngUrl` in
 * <agentDir>/web-tools.json. Offsite hosts simply omit it and paper_search
 * falls back to the curated science engine.
 */
export function searxngUrl(): string | undefined {
  const fromEnv = process.env.PI_WEB_SEARXNG_URL?.trim();
  const raw = fromEnv || readHostSettings().searxngUrl?.trim();
  return raw ? raw.replace(/\/+$/, "") : undefined;
}

export type SearchHit = {
  title: string;
  url: string;
  snippet: string;
  origin: string;
};

/** Deduplicate hits by URL, keeping the first occurrence. */
export function dedupeByUrl(hits: SearchHit[]): SearchHit[] {
  const seen = new Set<string>();
  const out: SearchHit[] = [];
  for (const hit of hits) {
    const key = hit.url.split("#")[0];
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(hit);
  }
  return out;
}

/** Render hits as compact text for the model. */
export function formatHits(hits: SearchHit[], note?: string): string {
  if (hits.length === 0) return note ? `No results. ${note}` : "No results.";
  const body = hits
    .map((hit, index) => {
      const lines = [`${index + 1}. ${hit.title}`, `   ${hit.url}`, `   [${hit.origin}]`];
      if (hit.snippet) lines[3] = `   ${hit.snippet}`;
      return lines.join("\n");
    })
    .join("\n\n");
  return note ? `${body}\n\n${note}` : body;
}
