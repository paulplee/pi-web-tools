/**
 * Curated retrieval for Pi: authoritative documentation and scientific literature.
 *
 * Two tools, both built on Google Programmable Search (PSE) engines over a
 * hand-picked corpus, plus optional SearXNG science aggregation on LAN hosts.
 *
 * Why a curated corpus instead of "just search the web": plain web search
 * ranks by popularity, so library questions surface blog spam before the
 * official reference. Restricting Google's ranking to ~45 vetted domains
 * (docs.rs, MDN, python.org, nginx.org, stackoverflow.com, …) removes that
 * layer. Measured: `django select_related` returns three consecutive
 * docs.djangoproject.com pages instead of a medium/dev.to mix.
 *
 * The PSE JSONP flow needs no API key: fetch `cse.js?cx=<CX>`, take the
 * `cse_token` it embeds, then query `cse.google.com/cse/element/v1`. Token is
 * cached in-process for 45 minutes. This is the same path SearXNG's
 * google_cse engine uses, so behaviour matches the box that already serves
 * OpenWebUI.
 *
 * Configuration (all optional):
 *   PI_WEB_CSE_DOCS       Programmable Search engine id for the docs corpus
 *   PI_WEB_CSE_SCIENCE    Programmable Search engine id for the science corpus
 *   PI_WEB_SEARXNG_URL    SearXNG base URL (LAN only, e.g. http://10.10.1.3:8888)
 *                         When unset, paper_search still works via the science
 *                         CSE alone; the LAN aggregation is simply skipped.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  CSE_DOCS_CX,
  CSE_SCIENCE_CX,
  USER_AGENT,
  dedupeByUrl,
  formatHits,
  searxngUrl,
  type SearchHit,
} from "./config";

type CseToken = { cseTok: string; cselibv: string; exp: string; fetchedAt: number };

const TOKEN_TTL_MS = 45 * 60_000;
const tokenCache = new Map<string, CseToken>();

async function getCseToken(cx: string, signal?: AbortSignal): Promise<CseToken> {
  const cached = tokenCache.get(cx);
  if (cached && Date.now() - cached.fetchedAt < TOKEN_TTL_MS) return cached;

  const response = await fetch(`https://www.google.com/cse/cse.js?cx=${encodeURIComponent(cx)}`, {
    headers: { "User-Agent": USER_AGENT },
    signal,
  });
  if (!response.ok) {
    throw new Error(
      `Programmable Search engine ${cx} is not reachable (HTTP ${response.status}). ` +
        "Check PI_WEB_CSE_DOCS / PI_WEB_CSE_SCIENCE.",
    );
  }

  const script = await response.text();
  const end = script.lastIndexOf("});");
  const start = script.lastIndexOf("({");
  if (start < 0 || end < 0) throw new Error("Programmable Search returned an unexpected script shape.");

  let opts: Record<string, unknown>;
  try {
    opts = JSON.parse(script.slice(start + 1, end + 1)) as Record<string, unknown>;
  } catch {
    throw new Error("Programmable Search token was not valid JSON.");
  }

  const cseTok = String(opts["cse_token"] ?? "");
  if (!cseTok) throw new Error("Programmable Search did not return a cse_token.");

  const token: CseToken = {
    cseTok,
    cselibv: String(opts["cselibVersion"] ?? ""),
    exp: Array.isArray(opts["exp"]) ? (opts["exp"] as unknown[]).join(",") : String(opts["exp"] ?? ""),
    fetchedAt: Date.now(),
  };
  tokenCache.set(cx, token);
  return token;
}

async function cseSearch(
  cx: string,
  query: string,
  num: number,
  origin: string,
  signal?: AbortSignal,
): Promise<SearchHit[]> {
  const token = await getCseToken(cx, signal);

  const params = new URLSearchParams({
    rsz: "filtered_cse",
    num: String(num),
    hl: "en",
    cselibv: token.cselibv,
    cx,
    q: query,
    safe: "off",
    cse_tok: token.cseTok,
    callback: "_",
    rurl: "",
    searchtype: "",
  });
  if (token.exp) params.set("exp", token.exp);

  const response = await fetch(`https://cse.google.com/cse/element/v1?${params.toString()}`, {
    headers: { "User-Agent": USER_AGENT, Referer: "https://cse.google.com/" },
    signal,
  });
  if (!response.ok) throw new Error(`Programmable Search query failed (HTTP ${response.status}).`);

  const body = await response.text();
  let data: { error?: { message?: string }; results?: Record<string, unknown>[] };
  try {
    data = JSON.parse(body.slice(body.indexOf("{"), body.lastIndexOf("}") + 1)) as typeof data;
  } catch {
    throw new Error("Programmable Search returned a non-JSON payload.");
  }
  if (data.error) throw new Error(`Programmable Search error: ${data.error.message ?? "unknown"}`);

  return (data.results ?? []).map((item) => ({
    title: String(item["titleNoFormatting"] ?? item["title"] ?? "(untitled)"),
    url: String(item["url"] ?? ""),
    snippet: String(item["content"] ?? item["snippet"] ?? "")
      .replace(/<[^>]+>/g, "")
      .trim(),
    origin,
  }));
}

/** SearXNG science category: arxiv, pubmed, openaire, semantic scholar, pdbe. */
async function searxngScience(
  query: string,
  limit: number,
  signal?: AbortSignal,
): Promise<SearchHit[]> {
  const base = searxngUrl();
  if (!base) return [];

  const params = new URLSearchParams({
    q: query,
    format: "json",
    language: "en",
    categories: "science",
  });

  const response = await fetch(`${base}/search?${params.toString()}`, {
    headers: { Accept: "application/json" },
    signal,
  });
  if (!response.ok) return [];

  const data = (await response.json()) as {
    results?: Array<{ title?: string; url?: string; content?: string; engines?: string[] }>;
  };

  return (data.results ?? []).slice(0, limit).map((item) => ({
    title: String(item.title ?? "(untitled)"),
    url: String(item.url ?? ""),
    snippet: String(item.content ?? "")
      .replace(/<[^>]+>/g, "")
      .trim(),
    origin: (item.engines ?? []).join("+") || "searxng",
  }));
}

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "docs_search",
    label: "Docs search",
    description:
      "Search a curated corpus of official developer documentation (docs.rs, MDN, python.org, nginx.org, kubernetes.io, postgresql.org, crates.io, Stack Overflow, and similar) using Google's ranking restricted to those domains. Use it when the answer should come from an authoritative reference rather than the open web.",
    promptSnippet: "Search official docs/API references over a vetted domain corpus (Google CSE)",
    promptGuidelines: [
      "Use docs_search for library, framework, language and API questions — the corpus is restricted to official documentation and Stack Overflow, so it avoids blog spam.",
      "Use web_search instead when the question is about news, releases, comparisons, or anything not covered by official documentation.",
    ],
    parameters: Type.Object({
      query: Type.String({
        minLength: 1,
        description: "What to look up, e.g. 'nginx proxy_pass websocket upgrade headers'.",
      }),
    }),
    async execute(_toolCallId, params, signal) {
      const hits = await cseSearch(CSE_DOCS_CX, params.query, 10, "docs", signal);
      return {
        content: [{ type: "text" as const, text: formatHits(hits) }],
        details: {
          query: params.query,
          engine: "google-cse",
          cx: CSE_DOCS_CX,
          results: hits.map((hit) => ({ title: hit.title, url: hit.url })),
        },
      };
    },
  });

  pi.registerTool({
    name: "paper_search",
    label: "Paper search",
    description:
      "Search scientific literature: a curated science corpus (arXiv, PubMed, MDPI, OpenReview and similar) plus, on hosts that can reach SearXNG, the arxiv/pubmed/openaiRE/semantic-scholar indexes. Use it for research questions, prior art, and citation lookups.",
    promptSnippet: "Search scientific literature (curated science CSE + optional SearXNG indexes)",
    promptGuidelines: [
      "Use paper_search for scientific literature, prior art and citation questions; use web_search for general web pages about a paper.",
      "paper_search returns abstracts and index hits, not full text — use web_fetch on a result URL when the full paper matters.",
    ],
    parameters: Type.Object({
      query: Type.String({ minLength: 1, description: "Literature query, e.g. 'low-rank adaptation large language models'." }),
    }),
    async execute(_toolCallId, params, signal) {
      const limit = 12;
      const cseHits = await cseSearch(CSE_SCIENCE_CX, params.query, 10, "science-cse", signal);
      // SearXNG adds arxiv/pubmed/openaire coverage on LAN hosts. A failure here
      // must not lose the CSE hits, so it is best-effort by design.
      let lanHits: SearchHit[] = [];
      let lanNote = "";
      if (searxngUrl()) {
        try {
          lanHits = await searxngScience(params.query, limit, signal);
        } catch (error) {
          lanNote = `\n\n(SearXNG science aggregation unavailable: ${(error as Error).message})`;
        }
      }

      const hits = dedupeByUrl([...lanHits, ...cseHits]).slice(0, limit);
      const note = [searxngUrl() ? "" : "SearXNG aggregation disabled (PI_WEB_SEARXNG_URL unset) — curated science CSE only.", lanNote]
        .filter(Boolean)
        .join("");

      return {
        content: [{ type: "text" as const, text: formatHits(hits, note) }],
        details: {
          query: params.query,
          engines: { cse: cseHits.length, searxng: lanHits.length },
          results: hits.map((hit) => ({ title: hit.title, url: hit.url, origin: hit.origin })),
        },
      };
    },
  });
}
