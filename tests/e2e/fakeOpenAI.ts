// A fake OpenAI Responses API on 127.0.0.1 for the LOCAL e2e tests. The dev server (scripts/local-test/dev-local.mjs)
// always points OPENAI_BASE_URL here with a fake key, so the real reader's whole path (download -> reserve -> HTTP
// call -> parse -> finish) runs with no network and no cost. Every request is kept for the test to inspect.
import { createServer, type Server } from "node:http";

export type FakeReply = { status: number; body: unknown };
export type FakeOpenAI = { requests: any[]; queue: FakeReply[]; close: () => Promise<void> };

export const usage = (i: number, o: number) => ({ input_tokens: i, output_tokens: o, total_tokens: i + o, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 500 } });
export const okReply = (result: unknown, u = usage(9000, 3000)): FakeReply => ({
  status: 200,
  body: { id: "resp_fake", status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: JSON.stringify(result) }] }], usage: u },
});

export async function startFakeOpenAI(port: number): Promise<FakeOpenAI> {
  const requests: any[] = [];
  const queue: FakeReply[] = [];
  const server: Server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      requests.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: JSON.parse(raw || "null") });
      const next = req.method === "POST" && req.url === "/v1/responses" ? queue.shift() : undefined;
      const reply = next ?? { status: 500, body: { error: { message: "fake OpenAI: no reply queued" } } };
      res.writeHead(reply.status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(reply.body));
    });
  });
  await new Promise<void>((ok, fail) => server.once("error", fail).listen(port, "127.0.0.1", () => ok()));
  return { requests, queue, close: () => new Promise<void>((ok) => server.close(() => ok())) };
}
