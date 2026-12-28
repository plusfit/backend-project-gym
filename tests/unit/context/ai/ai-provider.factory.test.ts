import { Logger } from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AiService } from "../../../../src/context/ai/ai.service";
import { createAiProvider } from "../../../../src/context/ai/providers/ai-provider.factory";
import { InMemoryAiRepository } from "./in-memory-ai.repository";
import { createConfig } from "./provider-fakes";
import { CLIENT_ID } from "./schedule-fakes";

describe("createAiProvider", () => {
  let error: ReturnType<typeof vi.spyOn>;
  let warn: ReturnType<typeof vi.spyOn>;
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
    error = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const chat = (env: Record<string, string>) => {
    const config = createConfig(env);
    const service = new AiService(
      new InMemoryAiRepository(),
      createAiProvider(config),
      {} as never,
      {} as never,
      config,
    );
    return service.chat(CLIENT_ID, "hola");
  };

  it.each([
    [undefined, "openai", "gpt-4o-mini"],
    [" ", "openai", "gpt-4o-mini"],
    ["openai", "openai", "gpt-4o-mini"],
    [" Gemini ", "gemini", "gemini-3.8-flash"],
  ])("selects the provider for AI_PROVIDER=%s", (value, name, model) => {
    const env: Record<string, string> = { OPENAI_API_KEY: "a", GEMINI_API_KEY: "b" };
    if (value !== undefined) env.AI_PROVIDER = value;

    expect(createAiProvider(createConfig(env))).toMatchObject({ name, model });
    expect(error).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it("does not fall back to the other provider when the key is missing", async () => {
    await expect(chat({ AI_PROVIDER: "gemini", OPENAI_API_KEY: "a" })).rejects.toMatchObject({ status: 503 });
    await expect(chat({ GEMINI_API_KEY: "b" })).rejects.toMatchObject({ status: 503 });

    expect(warn.mock.calls.map(([message]) => message)).toEqual([
      expect.stringContaining("gemini is not set"),
      expect.stringContaining("openai is not set"),
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports an unknown provider without printing its value, and answers 503", async () => {
    const env = { AI_PROVIDER: "sk-pasted-key", OPENAI_API_KEY: "a", GEMINI_API_KEY: "b" };

    await expect(chat(env)).rejects.toMatchObject({ status: 503 });

    expect(error).toHaveBeenCalledWith(expect.stringContaining("Use one of: openai, gemini"));
    expect(JSON.stringify(error.mock.calls)).not.toContain("sk-pasted-key");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
