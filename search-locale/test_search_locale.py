"""No API keys, live search, or language model calls."""

import asyncio
import os
import unittest
from itertools import product

os.environ["PYDANTIC_AI_NO_VERSION_CHECK"] = "1"
os.environ["PYDANTIC_AI_NO_BANNER"] = "1"

import httpx
from pydantic import SecretStr
from pydantic_ai import models

from demo import TEST_KEY, Reply, Trace, run_case
from search_locale import ENDPOINT, Market, search_capability


def json_reply(payload: object, status: int = 200) -> Reply:
    def reply(_: httpx.Request) -> httpx.Response:
        return httpx.Response(status, json=payload)

    return reply


def row(rank: int, *, link: str | None = None) -> dict[str, object]:
    return {
        "position": rank,
        "title": f"Paper {rank}",
        "link": link or f"https://example.invalid/{rank}",
    }


async def pinned(reply: Reply) -> Trace:
    return await run_case(native_available=True, native_first=False, reply=reply)


class Dispatch(unittest.IsolatedAsyncioTestCase):
    async def test_native_support_alone_does_not_change_pinned_search(self) -> None:
        for available, prefer in product([True, False], repeat=2):
            with self.subTest(native=available, native_first=prefer):
                trace = await run_case(native_available=available, native_first=prefer)
                if available and prefer:
                    self.assertEqual(trace.native_tools, ["web_search"])
                    self.assertEqual(
                        (trace.schemas, trace.requests, trace.returns), ([], [], [])
                    )
                else:
                    self.assertEqual(trace.native_tools, [])
                    self.assertEqual(len(trace.requests), 1)
                    self.assertEqual(trace.returns[0].status, "ok")

    async def test_locale_is_fixed_even_when_the_query_contains_a_parameter(self) -> None:
        variants: list[tuple[Market, str, str, str]] = [
            ("he-IL", "תחבורה ציבורית &hl=en", "iw", "il"),
            ("ar-IL", "مكتبة عامة &gl=us", "ar", "il"),
            ("en-US", "café + tea & ice?", "en", "us"),
        ]
        for locale, query, hl, gl in variants:
            with self.subTest(locale=locale):
                trace = await run_case(
                    native_available=True, native_first=False, market=locale, query=query
                )
                self.assertEqual(
                    trace.requests, [{"engine": "google", "q": query, "gl": gl, "hl": hl}]
                )
                self.assertEqual(
                    trace.returns[0].results[0].link, f"https://example.invalid/{hl}/directory"
                )

    async def test_model_cannot_supply_a_different_market(self) -> None:
        trace = await run_case(native_available=False, native_first=False, unexpected_args=True)
        self.assertFalse(trace.schemas[0]["additionalProperties"])
        self.assertEqual(set(trace.schemas[0]["properties"]), {"query"})
        self.assertEqual(trace.requests, [])
        self.assertEqual(trace.returns, [])
        self.assertEqual(trace.outcomes, ["retried"])

    async def test_parallel_agents_do_not_share_language_or_country(self) -> None:
        locales: list[Market] = ["ar-IL", "en-US", "he-IL"]
        outcomes = await asyncio.gather(
            *(run_case(native_available=True, native_first=False, market=m) for m in locales)
        )
        self.assertEqual(
            [(r.requests[0]["hl"], r.requests[0]["gl"]) for r in outcomes],
            [("ar", "il"), ("en", "us"), ("iw", "il")],
        )

    async def test_invalid_queries_make_no_request(self) -> None:
        for q in ["   ", "x" * 401]:
            result = await run_case(native_available=False, native_first=False, query=q)
            self.assertEqual(result.requests, [])
            self.assertEqual(result.returns[0].status, "query_error")

    async def test_bounds_and_key_are_configuration_errors(self) -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(json_reply({}))) as client:
            for key, limit in [(" ", 5), (TEST_KEY, 0), (TEST_KEY, 11)]:
                with self.assertRaises(ValueError):
                    search_capability(
                        client=client, api_key=SecretStr(key), market="he-IL", limit=limit
                    )


class Results(unittest.IsolatedAsyncioTestCase):
    async def test_results_preserve_rank_when_bad_items_and_duplicates_are_skipped(
        self,
    ) -> None:
        raw = [row(1), row(2, link="https://example.invalid/1"), {"title": "no link"}, row(4)]
        result = (await pinned(json_reply({"organic_results": raw}))).returns[0]
        self.assertEqual((result.status, result.dropped), ("partial", 2))
        self.assertEqual([h.position for h in result.results], [1, 4])

    async def test_missing_or_broken_payload_is_not_an_empty_result(self) -> None:
        for payload, expected in [
            ({"organic_results": []}, "empty"),
            ({"organic_results": [{"link": "x"}]}, "unusable"),
            ({"error": "failed", "organic_results": []}, "provider_error"),
            ({"organic_results": {}}, "unexpected_response"),
            ({"search_metadata": {}}, "unexpected_response"),
            (None, "unexpected_response"),
        ]:
            with self.subTest(payload=payload):
                result = (await pinned(json_reply(payload))).returns[0]
                self.assertEqual(result.status, expected)
                self.assertEqual(result.results, ())

    async def test_error_text_and_credentials_are_not_exposed_to_the_model(self) -> None:
        for status, expected in [
            (200, "provider_error"),
            (401, "provider_error"),
            (429, "rate_limited"),
            (503, "provider_error"),
        ]:
            trace = await pinned(json_reply({"error": "private details " + TEST_KEY}, status))
            self.assertEqual(trace.returns[0].status, expected)
            self.assertNotIn(TEST_KEY, trace.model_messages)
            self.assertNotIn("private details", trace.model_messages)
            self.assertEqual(len(trace.requests), 1)

    async def test_malformed_json(self) -> None:
        trace = await pinned(lambda _: httpx.Response(200, content=b"invalid"))
        self.assertEqual(trace.returns[0].status, "unexpected_response")

    async def test_network_error_does_not_leak_details_or_retry(self) -> None:
        def fail(r: httpx.Request) -> httpx.Response:
            raise httpx.ReadTimeout("timeout " + TEST_KEY, request=r)

        trace = await pinned(fail)
        self.assertEqual(trace.returns[0].status, "unavailable")
        self.assertNotIn(TEST_KEY, trace.model_messages)
        self.assertEqual(len(trace.requests), 1)

    async def test_redirect_does_not_trigger_an_extra_call(self) -> None:
        trace = await pinned(
            lambda _: httpx.Response(302, headers={"Location": ENDPOINT + "/other"})
        )
        self.assertEqual(len(trace.requests), 1)
        self.assertEqual(trace.returns[0].status, "provider_error")

    async def test_rejects_unusable_citations_without_visiting_them(self) -> None:
        bad = [
            "relative/path",
            "no url",
            "ftp://example.invalid/",
            "https://user@example.invalid",
            "https://bad.invalid:abc/path",
            "https://example.invalid/with space",
            "https://[",
        ]
        raw = [row(i + 1, link=url) for i, url in enumerate(bad)]
        trace = await pinned(json_reply({"organic_results": raw}))
        self.assertEqual(len(trace.requests), 1)
        result = trace.returns[0]
        self.assertEqual((result.status, result.dropped), ("unusable", len(bad)))

    async def test_result_count_text_size_and_model_fields_are_bounded(self) -> None:
        rows = [
            row(i + 1)
            | {"title": "a" * 400, "snippet": "b" * 900, "other": "unwanted provider metadata"}
            for i in range(7)
        ]
        trace = await run_case(
            native_available=False,
            native_first=True,
            limit=2,
            reply=json_reply({"organic_results": rows}),
        )
        result = trace.returns[0]
        self.assertEqual(len(result.results), 2)
        self.assertEqual(len(result.results[0].title), 240)
        self.assertEqual(len(result.results[0].snippet or ""), 600)
        self.assertNotIn("unwanted provider metadata", trace.model_messages)


def setUpModule() -> None:
    models.ALLOW_MODEL_REQUESTS = False
