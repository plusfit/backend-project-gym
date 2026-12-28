import nock from "nock";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GeminiProvider } from "../../../../src/context/ai/providers/gemini.provider";
import { OpenAiProvider } from "../../../../src/context/ai/providers/openai.provider";
import { createConfig, respond } from "./provider-fakes";

const config = createConfig({ OPENAI_API_KEY: "a", GEMINI_API_KEY: "b" });

describe.each([
  ["openai", new OpenAiProvider(config)],
  ["gemini", new GeminiProvider(config)],
])("Transient failures of %s", (_name, provider) => {
  const fetchMock = vi.fn();
  const fail = (timeoutMs = 1000) =>
    provider
      .complete({ messages: [{ role: "user", content: "x" }], tools: [], allowTools: true, timeoutMs })
      .catch((error: unknown) => error);

  beforeEach(() => {
    nock.disableNetConnect();
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    nock.enableNetConnect();
  });

  // The provider itself never retries: AiService owns the time budget.
  afterEach(() => expect(fetchMock).toHaveBeenCalledTimes(1));

  it.each([500, 502, 503, 504])("marks %i as transient", async status => {
    fetchMock.mockImplementation(async () => respond({ error: { message: "x" } }, status));
    expect(await fail()).toMatchObject({ transient: true });
  });

  it.each([400, 401, 402, 403, 404, 408, 409, 422, 429, 501])("does not mark %i", async status => {
    fetchMock.mockImplementation(async () => respond({ error: { message: "x" } }, status));
    expect(await fail()).toMatchObject({ name: "AiProviderError", transient: false });
  });

  it("marks a connection error as transient", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed", { cause: new Error("ECONNRESET") }));
    expect(await fail()).toMatchObject({
      code: expect.stringMatching(/^connection_failed/),
      transient: true,
    });
  });

  it("does not mark a connection timeout", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed", { cause: new Error("connect ETIMEDOUT") }));
    expect(await fail()).toMatchObject({ code: expect.stringMatching(/^timeout/), transient: false });
  });

  it("does not mark our own timeout", async () => {
    fetchMock.mockImplementation(
      (_url, { signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason));
        }),
    );
    expect(await fail(20)).toMatchObject({ code: expect.stringMatching(/^timeout/), transient: false });
  });
});
