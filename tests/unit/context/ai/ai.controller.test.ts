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

  beforeEach(() => vi.clearAllMocks());

  afterAll(async () => {
    await app.close();
    vi.unstubAllEnvs();
  });

  const send = (method: "GET" | "POST" | "PATCH", url: string, payload?: object, role = "User") =>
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
      send("PATCH", "/ai/messages/m1/feedback", { feedback: null }),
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
    expect((await send("PATCH", "/ai/messages/m1/feedback", { feedback: "x" })).statusCode).toBe(400);
    expect((await send("PATCH", "/ai/messages/m1/feedback", {})).statusCode).toBe(400);
  });

  it("requires a token with an allowed role", async () => {
    expect((await app.inject({ method: "GET", url: "/ai/history" })).statusCode).toBe(401);
    expect((await send("GET", "/ai/history", undefined, "Client")).statusCode).toBe(403);
    expect((await send("GET", "/ai/history", undefined, "Admin")).statusCode).toBe(200);
  });
});
