# Where did the Hebrew search setting go?

Change the model behind a Pydantic AI agent and the same search tool can disappear. That matters if a product promises a particular market, like Hebrew results for someone searching from Israel.

This example wires a custom SearchApi tool into [Pydantic AI’s WebSearch capability](https://github.com/pydantic/pydantic-ai/blob/main/docs/capabilities/web-search.md). It switches the model profile and records which tool the framework makes available. The model and HTTP responses are fixtures. The framework and request construction are real.

## One query, four routes

The scripted model calls the local tool once when it is available. Otherwise it reports which native tool the framework offered. The local tool points at an in-memory HTTP transport. No external service is called.

| Model supports native search | Configuration | Tool offered | Requests captured |
| --- | --- | --- | ---: |
| No | SearchApi only | `search_web` | 1 |
| No | Native first | `search_web` | 1 |
| Yes | SearchApi only | `search_web` | 1 |
| Yes | Native first | `web_search` | 0 |

The zero in the last row is expected. With `WebSearch(local=search_web)`, a model that supports native search gets its own tool. The local function never sees the query. For a workflow that depends on SearchApi parameters, the adapter defaults to `WebSearch(native=False, local=search_web)`.

This controls **which tool is offered**. A real model can still decide to skip search. The example cannot predict which results a search engine would return.

## Reproduce

Use Python 3.12 and [uv](https://docs.astral.sh/uv/). The first command installs the locked packages. The remaining commands run offline. No account, API key or model weights are needed.

```sh
uv sync --frozen --no-build
uv run --frozen --offline python demo.py
uv run --frozen --offline python -m unittest -v test_search_locale
uv run --frozen --offline ruff check .
uv run --frozen --offline mypy search_locale.py demo.py test_search_locale.py
```

The [demo](demo.py) uses Pydantic AI 2.81.0, `FunctionModel` and HTTPX’s `MockTransport`. It checks the request method, endpoint, authorization header and query parameter names before accepting a request. It never follows result links. The [14 tests](test_search_locale.py) exercise the agent through the same path.

## Language and country are separate

[SearchApi’s Google documentation](https://www.searchapi.io/docs/google) specifies `iw` for the Hebrew interface. The application chooses the market before exposing the tool. The only model argument is `query`.

| Requested market | Interface language `hl` | Search country `gl` |
| --- | --- | --- |
| Hebrew in Israel | iw | il |
| Arabic in Israel | ar | il |
| English in the US | en | us |

One test puts the text `&gl=us` in an Arabic query. It stays inside the query. A second test passes a separate `gl` argument. The framework requests a correction without issuing HTTP. A third runs three agents concurrently to check that locale choices stay separate.

## What reaches the agent

The [adapter](search_locale.py) returns a small typed page of organic citations with the original ranks. If a row is missing a usable title or link, it can keep the other rows and report a partial page. Results are limited by count and text length. The tool never visits the links.

An empty list, an absent result section, an HTTP failure and a rate limit produce different outcomes. The caller can decide how to recover. The tool makes no automatic retry and passes no raw provider error message back to the model.

This is a narrow integration study for three markets. It does not cover all Google response formats, verify live rankings or prove that URLs are safe to visit. Before shipping, I would check the fixtures against consented live requests and put the example through a second provider profile with actual model calls.

Built with Codex assistance. All queries, credentials and results in the tests are fictional. This is an independent example.
