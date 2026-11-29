# pi-web-tools

Web search and page fetch for [Pi](https://pi.dev), plus curated retrieval over a
vetted documentation corpus and the scientific literature.

One package, three layers, so the same install works on a LAN workstation, a Mac,
and an offsite VPS with no route to your internal network.

| tool | layer | needs | what it is |
|---|---|---|---|
| `web_search` | universal | Exa key | Exa semantic search; takes `query` **and** `objective` |
| `web_fetch` | universal | Exa key | Exa `/contents` — URL to clean text, PDFs included |
| `docs_search` | curated | internet | Google Programmable Search over ~45 official docs domains |
| `paper_search` | curated | internet (+ optional LAN) | Science CSE, plus arxiv/pubmed/openaire via SearXNG when reachable |

## Install

```bash
pi install git:github.com/paulplee/pi-web-tools@v1
```

Or from a local checkout:

```bash
pi install ./pi-web-tools
```

Then provide the Exa key (never committed):

```bash
install -d -m 700 ~/.pi/agent/secrets
printf '%s' '<exa-api-key>' > ~/.pi/agent/secrets/exa.key
chmod 600 ~/.pi/agent/secrets/exa.key
```

`EXA_API_KEY` in the environment takes precedence over the file.

## Verify

```bash
bin/check.sh          # key, Exa, both CSEs, optional SearXNG
bin/check.sh --live   # plus one real Exa query (~$0.007)
```

On hosts that cannot reach your LAN, leave `PI_WEB_SEARXNG_URL` unset:
`paper_search` still works from the science CSE, and `web_search`/`web_fetch`
never needed the LAN.

## Configuration

| variable | default | purpose |
|---|---|---|
| `EXA_API_KEY` | — | preferred over the key file |
| `PI_WEB_CSE_DOCS` | `530eb536b908442e0` | Programmable Search engine id, docs corpus |
| `PI_WEB_CSE_SCIENCE` | `55f6c8249652248cd` | Programmable Search engine id, science corpus |
| `PI_WEB_SEARXNG_URL` | unset | e.g. `http://10.10.1.3:8888`; LAN hosts only |

## Why these choices

**Exa for the open web.** It returns page highlights rather than bare snippets,
and taking a required `objective` alongside `query` measurably improves ranking —
the model states what should rank first, what to skip, and which facts to pull.

**A curated corpus instead of "just search harder".** Plain web search ranks by
popularity, so a Django question surfaces a medium/dev.to mix before the official
reference. Pointing Google's ranking at ~45 vetted domains (docs.rs, MDN,
python.org, nginx.org, kubernetes.io, crates.io, Stack Overflow, …) removes that
layer entirely: `django select_related` returns three consecutive
`docs.djangoproject.com` pages.

**No scraping.** Every tool calls an API-shaped endpoint. DuckDuckGo HTML
scraping was measured from four hosts and returned 10 results from two and 0 from
the other two, changing between runs — a scraper's behaviour is a property of the
IP that runs it, not of the code.

**No API key for the CSE layer.** Google's Programmable Search JSONP flow only
needs the public engine id: fetch `cse.js?cx=<CX>`, take the embedded
`cse_token`, query `cse.google.com/cse/element/v1`. That is the same path
SearXNG's `google_cse` engine uses, so results match the box that already serves
OpenWebUI.

## Layout

```
package.json          pi manifest (pi.extensions)
src/config.ts         key resolution, CSE ids, formatting helpers
src/exa-search.ts     web_search + web_fetch
src/curated-search.ts docs_search + paper_search
bin/check.sh          per-host preflight
```

## Licence

MIT
