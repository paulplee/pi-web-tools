/**
 * Exa-backed web search + page fetch.
 *
 * Follows the build-with-exa skill's "Search as an LLM Tool" pattern:
 *  - `web_search` takes `query` AND `objective`, forwards both unchanged
 *  - recommended request only: type "auto" + contents.highlights
 *  - `web_fetch` is a separate tool for known URLs (Exa /contents)
 *
 * The tools always register; when no key is configured they fail with
 * instructions rather than disappearing silently (a missing tool is much
 * harder to diagnose than a tool that explains itself).
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { missingExaKeyMessage, resolveExaKey } from "./config";

const EXA_SEARCH_URL = "https://api.exa.ai/search";
const EXA_CONTENTS_URL = "https://api.exa.ai/contents";

/** Verbatim description required by the skill for LLM-callable search. */
const OBJECTIVE_DESCRIPTION =
  "Goal for this search turn; say which documents should rank first, which should be excluded, and what specific facts or figures to pull from them.";

/** Keeps a single page from flooding the context window. */
const MAX_PAGE_CHARS = 20_000;

type ExaResult = {
  id?: string;
  title?: string | null;
  url: string;
  publishedDate?: string | null;
  author?: string | null;
  highlights?: string[];
  text?: string;
};

type ExaResponse = {
  results?: ExaResult[];
  costDollars?: { total?: number };
};

function requireKey(): string {
  const key = resolveExaKey();
  if (!key) throw new Error(missingExaKeyMessage());
  return key;
}

async function callExa(
  url: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<ExaResponse> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": requireKey() },
    body: JSON.stringify(body),
    signal,
  });

  const raw = await response.text();
  let parsed: (ExaResponse & { error?: string; message?: string }) | undefined;
  try {
    parsed = JSON.parse(raw) as ExaResponse & { error?: string; message?: string };
  } catch {
    parsed = undefined;
  }

  if (!response.ok) {
    const detail = parsed?.error || parsed?.message || raw.slice(0, 400) || "no response body";
    throw new Error(`Exa API ${response.status} ${response.statusText}: ${detail}`);
  }
  if (!parsed) throw new Error("Exa API returned a non-JSON response.");

  return parsed;
}

function formatSearchResults(results: ExaResult[]): string {
  if (results.length === 0) return "No results.";

  return results
    .map((result, index) => {
      const lines: string[] = [`${index + 1}. ${result.title?.trim() || "(untitled)"}`];
      lines.push(result.url);
      if (result.publishedDate) lines.push(`published: ${result.publishedDate}`);
      const highlights = (result.highlights ?? [])
        .map((chunk) => chunk.trim())
        .filter(Boolean)
        .join("\n   … ");
      if (highlights) lines.push(`   ${highlights}`);
      return lines.join("\n");
    })
    .join("\n\n");
}

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "web_search",
    label: "Web search",
    description:
      "Search the live web with Exa's semantic index. Use for current docs, library versions, error messages, releases, and anything that may have changed since training. Returns titles, URLs, and page highlights — use web_fetch to read a result in full.",
    promptSnippet: "Search the live web (Exa); returns titles, URLs, and highlights",
    promptGuidelines: [
      "Call web_search before answering unless you're certain the answer can't have changed since your training cutoff.",
      "When calling web_search, put the retrieval intent in `query` and the goal of the turn in `objective`: what should rank first, what to skip, which facts or figures to pull.",
      "Use web_fetch on promising web_search results instead of re-searching for the same page.",
      "Prefer docs_search over web_search when the answer should come from official library or framework documentation.",
    ],
    parameters: Type.Object({
      query: Type.String({
        minLength: 1,
        description:
          "Natural-language retrieval intent: subject, constraints, time window, and source preferences.",
      }),
      objective: Type.String({ minLength: 1, description: OBJECTIVE_DESCRIPTION }),
    }),
    async execute(_toolCallId, params, signal) {
      const response = await callExa(
        EXA_SEARCH_URL,
        {
          query: params.query,
          objective: params.objective,
          type: "auto",
          contents: { highlights: true },
        },
        signal,
      );

      const results = response.results ?? [];
      const cost = response.costDollars?.total;
      const footer = cost === undefined ? "" : `\n\n— ${results.length} results, $${cost}`;

      return {
        content: [{ type: "text" as const, text: formatSearchResults(results) + footer }],
        details: {
          query: params.query,
          costUsd: cost,
          results: results.map((result) => ({
            title: result.title ?? "",
            url: result.url,
            publishedDate: result.publishedDate ?? null,
          })),
        },
      };
    },
  });

  pi.registerTool({
    name: "web_fetch",
    label: "Web fetch",
    description:
      "Read known URLs as clean text via Exa. Use after web_search when you need a page's full content, or for any URL the user provides.",
    promptSnippet: "Read known URLs as clean text (Exa contents)",
    promptGuidelines: [
      "Use web_fetch rather than curl when you need a page as readable text, and prefer URLs already returned by web_search.",
    ],
    parameters: Type.Object({
      urls: Type.Array(Type.String({ minLength: 1 }), {
        minItems: 1,
        maxItems: 5,
        description: "Absolute URLs to extract",
      }),
    }),
    async execute(_toolCallId, params, signal) {
      const response = await callExa(EXA_CONTENTS_URL, { urls: params.urls, text: true }, signal);

      const results = response.results ?? [];
      const cost = response.costDollars?.total;
      const pages = results.map((result) => {
        const body = (result.text ?? "").trim();
        const truncated = body.length > MAX_PAGE_CHARS;
        const text = truncated ? `${body.slice(0, MAX_PAGE_CHARS)}\n\n[truncated]` : body;
        const header = `### ${result.title?.trim() || result.url}\n${result.url}`;
        return body ? `${header}\n\n${text}` : `${header}\n\n(no text extracted)`;
      });

      const footer = cost === undefined ? "" : `\n\n— ${results.length} pages, $${cost}`;
      const content = pages.length > 0 ? pages.join("\n\n---\n\n") + footer : "No content extracted.";

      return {
        content: [{ type: "text" as const, text: content }],
        details: {
          costUsd: cost,
          pages: results.map((result) => ({
            title: result.title ?? "",
            url: result.url,
            characters: (result.text ?? "").length,
          })),
        },
      };
    },
  });
}
