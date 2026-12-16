"""Trace Pydantic AI's actual tool dispatch. The model and HTTP responses are local."""

import os

os.environ["PYDANTIC_AI_NO_VERSION_CHECK"] = "1"
os.environ["PYDANTIC_AI_NO_BANNER"] = "1"

import asyncio
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

import httpx
from pydantic import SecretStr
from pydantic_ai import Agent, models
from pydantic_ai.messages import (
    ModelMessage,
    ModelResponse,
    TextPart,
    ToolCallPart,
    ToolReturnPart,
)
from pydantic_ai.models.function import AgentInfo, FunctionModel
from pydantic_ai.native_tools import WebSearchTool
from pydantic_ai.profiles import ModelProfile

from search_locale import Market, Page, search_capability

TEST_KEY = "local-placeholder"
EXAMPLE_QUERY = "coffee & pastries"
type Reply = Callable[[httpx.Request], httpx.Response]


@dataclass
class Trace:
    native_tools: list[str] = field(default_factory=list)
    schemas: list[dict[str, Any]] = field(default_factory=list)
    requests: list[dict[str, str]] = field(default_factory=list)
    returns: list[Page] = field(default_factory=list)
    outcomes: list[str] = field(default_factory=list)
    model_messages: str = ""


def fixture(request: httpx.Request) -> httpx.Response:
    lang = request.url.params["hl"]
    return httpx.Response(
        200,
        json={
            "organic_results": [
                {
                    "position": 1,
                    "title": "Cafe directory",
                    "link": f"https://example.invalid/{lang}/directory",
                    "snippet": "Find a cafe by neighborhood.",
                }
            ]
        },
    )


async def run_case(
    *,
    native_available: bool,
    native_first: bool,
    market: Market = "he-IL",
    query: str = EXAMPLE_QUERY,
    reply: Reply = fixture,
    limit: int = 5,
    unexpected_args: bool = False,
) -> Trace:
    trace = Trace()

    async def choose(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        if len(messages) == 1:
            trace.native_tools = [t.kind for t in info.model_request_parameters.native_tools]
            trace.schemas = [t.parameters_json_schema for t in info.function_tools]
            if info.function_tools:
                inputs: dict[str, str] = {"query": query}
                if unexpected_args:
                    inputs["gl"] = "us"
                return ModelResponse(parts=[ToolCallPart(info.function_tools[0].name, inputs)])
        # In a native-only case we inspect tool availability, not a provider response.
        for part in messages[-1].parts:
            if isinstance(part, ToolReturnPart):
                trace.outcomes.append(part.outcome)
                if part.outcome == "retried":
                    continue
                if not isinstance(part.content, Page):
                    raise AssertionError("The returned tool value must be a Page")
                trace.returns.append(part.content)
        return ModelResponse(parts=[TextPart("Trace complete")])

    def receive(request: httpx.Request) -> httpx.Response:
        if request.method != "GET" or (
            str(request.url).split("?")[0] != "https://www.searchapi.io/api/v1/search"
        ):
            raise AssertionError("Unexpected route")
        if request.headers.get("Authorization") != "Bearer " + TEST_KEY:
            raise AssertionError("Expected a bearer header")
        if TEST_KEY in str(request.url):
            raise AssertionError("Key should not be in the URL")
        if sorted(k for k, _ in request.url.params.multi_items()) != [
            "engine",
            "gl",
            "hl",
            "q",
        ]:
            raise AssertionError("Unexpected or repeated parameter")
        trace.requests.append(dict(request.url.params))
        return reply(request)

    profile = ModelProfile(
        supported_native_tools=frozenset({WebSearchTool}) if native_available else frozenset()
    )
    model = FunctionModel(choose, profile=profile)
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(receive), trust_env=False, follow_redirects=True
    ) as client:
        capability = search_capability(
            client=client,
            api_key=SecretStr(TEST_KEY),
            market=market,
            native_first=native_first,
            limit=limit,
        )
        agent = Agent(model, capabilities=[capability])
        result = await agent.run("Exercise the configured search route")
        trace.model_messages = result.all_messages_json().decode()
    return trace


async def demo() -> None:
    profiles = [(False, False), (False, True), (True, False), (True, True)]
    print("native support  policy          tool offered        mock requests")
    for supported, preferred in profiles:
        trace = await run_case(native_available=supported, native_first=preferred)
        expected = int(not (supported and preferred))
        if len(trace.requests) != expected:
            raise AssertionError("Unexpected dispatch")
        policy = "native first" if preferred else "SearchApi"
        tool = "native web_search" if trace.native_tools else "search_web"
        print(f"{supported!s:16}{policy:16}{tool:20}{len(trace.requests)}")
    print("\nPinned route, same query each time. Each response is fictional.")
    for market in ("he-IL", "ar-IL", "en-US"):
        trace = await run_case(native_available=True, native_first=False, market=market)
        params = trace.requests[0]
        hit = trace.returns[0].results[0]
        print(f"{market}  hl={params['hl']}  gl={params['gl']}  {hit.link}")


if __name__ == "__main__":
    models.ALLOW_MODEL_REQUESTS = False
    asyncio.run(demo())
