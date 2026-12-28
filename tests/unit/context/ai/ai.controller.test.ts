import { ValidationPipe } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { FastifyAdapter, NestFastifyApplication } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import jwt from "jsonwebtoken";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { AiController } from "../../../../src/context/ai/ai.controller";
import { AiService } from "../../../../src/context/ai/ai.service";
import { AllExceptionsFilter } from "../../../../src/context/shared/filters/all-exceptions.filter";
import { ResponseInterceptor } from "../../../../src/context/shared/interceptors/response-success.interceptor";
import { CLIENT_ID, OTHER_CLIENT_ID } from "./schedule-fakes";

const SECRET = "unit-test-secret";

describe("AiController over HTTP", () => {
  let app: NestFastifyApplication;
  const service = {
    getHistory: vi.fn(async () => ({ messages: [] })),
    chat: vi.fn(async () => ({ message: {} })),
    reset: vi.fn(async () => ({ messages: [] })),
    confirmAction: vi.fn(async () => ({ action: { status: "failed" } })),
    cancelAction: vi.fn(async () => ({ action: {} })),
    setFeedback: vi.fn(async () => ({ message: {} })),
  };

  beforeAll(async () => {
    vi.stubEnv("JWT_ACCESS_SECRET", SECRET);
    const module = await Test.createTestingModule({
      controllers: [AiController],
      providers: [
        { provide: AiService, useValue: service },
        { provide: ConfigService, useValue: { get: () => SECRET } },
      ],
    }).compile();
    app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    // Same global setup as main.ts.
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }));
    app.useGlobalInterceptors(new ResponseInterceptor());
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterAll(async () => {
    await app.close();
    vi.unstubAllEnvs();
  });

  const send = (method: "GET" | "POST", url: string, payload?: object, role = "User") =>
    app.inject({
      method,
      url,
      payload,
      headers: { authorization: `Bearer ${jwt.sign({ _id: CLIENT_ID, role }, SECRET)}` },
    });

  it("wraps every route in the response envelope with status 200", async () => {
    const responses = await Promise.all([
      send("GET", "/ai/history"),
      send("POST", "/ai/chat", { message: "hola" }),
      send("POST", "/ai/reset"),
      send("POST", "/ai/actions/a1/confirm"),
      send("POST", "/ai/actions/a1/cancel"),
      send("POST", "/ai/messages/m1/feedback", { feedback: null }),
    ]);

    for (const response of responses) {
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ success: true, data: {} });
    }
    expect(service.chat).toHaveBeenCalledWith(CLIENT_ID, "hola");
    expect(service.confirmAction).toHaveBeenCalledWith(CLIENT_ID, "a1");
    expect(service.setFeedback).toHaveBeenCalledWith(CLIENT_ID, "m1", null);
  });

  it("rejects a client id in the body and invalid messages", async () => {
    const bodies = [
      { message: "hola", clientId: OTHER_CLIENT_ID },
      { message: "   " },
      { message: "a".repeat(1001) },
      {},
    ];
    for (const body of bodies) {
      expect((await send("POST", "/ai/chat", body)).statusCode).toBe(400);
    }
    expect((await send("POST", "/ai/chat", { message: "a".repeat(1000) })).statusCode).toBe(200);
    expect((await send("POST", "/ai/messages/m1/feedback", { feedback: "x" })).statusCode).toBe(400);
    expect((await send("POST", "/ai/messages/m1/feedback", {})).statusCode).toBe(400);
  });

  const routes: Array<["GET" | "POST", string, object | undefined, keyof typeof service]> = [
    ["GET", "/ai/history", undefined, "getHistory"],
    ["POST", "/ai/chat", { message: "hola" }, "chat"],
    ["POST", "/ai/reset", undefined, "reset"],
    ["POST", "/ai/actions/a1/confirm", undefined, "confirmAction"],
    ["POST", "/ai/actions/a1/cancel", undefined, "cancelAction"],
    ["POST", "/ai/messages/m1/feedback", { feedback: "up" }, "setFeedback"],
  ];

  it.each(["User", "Trainer", "Admin"])("lets %s use every route, only for their own account", async role => {
    for (const [method, url, payload, handler] of routes) {
      const other = `clientId=${OTHER_CLIENT_ID}&userId=${OTHER_CLIENT_ID}`;
      const response = await send(method, `${url}?${other}`, payload, role);
      expect(response.statusCode, url).toBe(200);
      expect(service[handler]).toHaveBeenCalledTimes(1);
      const [accountId, ...args] = service[handler].mock.calls[0] as unknown[];
      expect(accountId).toBe(CLIENT_ID);
      expect(JSON.stringify(args)).not.toContain(OTHER_CLIENT_ID);
    }
    const body = { message: "hola", clientId: OTHER_CLIENT_ID };
    expect((await send("POST", "/ai/chat", body, role)).statusCode).toBe(400);
  });

  it("requires a token with an allowed role on every route", async () => {
    for (const [method, url, payload, handler] of routes) {
      expect((await app.inject({ method, url, payload })).statusCode, url).toBe(401);
      expect((await send(method, url, payload, "Guest")).statusCode, url).toBe(403);
      expect(service[handler]).not.toHaveBeenCalled();
    }
  });
});
