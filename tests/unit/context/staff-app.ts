import { MiddlewareConsumer, Module, NestModule, Provider, Type, ValidationPipe } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { FastifyAdapter, NestFastifyApplication } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import jwt from "jsonwebtoken";

import { AppModule } from "../../../src/app/app.module";
import { ResponseInterceptor } from "../../../src/context/shared/interceptors/response-success.interceptor";

const SECRET = "test-access-secret";

export const SELF = "64b0000000000000000000f1";

/** Real middleware, guards, pipe, interceptor and controllers; the providers decide how real the rest is. */
export async function createStaffApp(controllers: Type[], providers: Provider[]) {
  @Module({
    controllers,
    providers: [
      ...providers,
      { provide: ConfigService, useValue: { get: (key: string) => (key === "JWT_ACCESS_SECRET" ? SECRET : undefined) } },
    ],
  })
  class StaffTestModule implements NestModule {
    configure(consumer: MiddlewareConsumer) {
      AppModule.prototype.configure.call(this, consumer);
    }
  }

  const moduleRef = await Test.createTestingModule({ imports: [StaffTestModule] }).compile();
  const app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter(), { logger: false });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }));
  app.useGlobalInterceptors(new ResponseInterceptor());
  await app.init();
  await app.getHttpAdapter().getInstance().ready();

  const call = (role: string, method: "GET" | "POST" | "PATCH", url: string, payload?: object) =>
    app.inject({
      method,
      url,
      payload,
      headers: { authorization: `Bearer ${jwt.sign({ _id: SELF, role }, SECRET)}` },
    });

  return { app, call };
}
