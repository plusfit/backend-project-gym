import { ConfigService } from "@nestjs/config";

export const createConfig = (env: Record<string, string>) =>
  ({ get: (key: string) => env[key] }) as unknown as ConfigService;

export const respond = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export const completion = (message: object) => ({
  choices: [{ message }],
  usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
});

/** The request the SDK sent, as it would travel over the network. */
export const readRequest = ([url, init]: any[]) => ({
  url: String(url),
  headers: Object.fromEntries(new Headers(init.headers).entries()),
  body: JSON.parse(init.body),
});
