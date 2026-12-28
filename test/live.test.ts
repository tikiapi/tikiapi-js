// Calls the real API, free endpoints only: the catalog, the status, the account and a price estimate.
// Nothing is ordered or charged. Runs only when TIKIAPI_API_KEY is set.
import { describe, expect, it } from "vitest";
import TikiAPI, { TikiAPIError } from "../src/index.js";

const key = process.env.TIKIAPI_API_KEY;

describe.skipIf(!key)("live API (free endpoints)", () => {
  const client = new TikiAPI({ apiKey: key });

  it("lists models with prices", async () => {
    const models = await client.models.list();
    expect(models.object).toBe("list");
    expect(models.data.length).toBeGreaterThan(0);
    const video = models.data.find((m) => m.kind === "video");
    expect(video?.pricing.length).toBeGreaterThan(0);
  });

  it("lists models without a key too", async () => {
    const models = await new TikiAPI({ apiKey: null }).models.list();
    expect(models.data.length).toBeGreaterThan(0);
  });

  it("reads the status", async () => {
    const status = await client.status.get();
    expect(status).toBeTypeOf("object");
  });

  it("reads the account", async () => {
    const account = await client.account.get();
    expect(account.object).toBe("account");
    expect(account.balance.currency).toBe("USD");
    expect(["live", "test"]).toContain(account.key_mode);
  });

  it("estimates a video order without placing it", async () => {
    const models = await client.models.list();
    const video = models.data.find((m) => m.kind === "video" && !m.sunset_at);
    expect(video).toBeDefined();
    const estimate = await client.generations.estimate({ model: video!.id, prompt: "A cat surfing a wave at sunset" });
    expect(estimate.object).toBe("estimate");
    expect(estimate.price).toMatch(/^\d+\.\d+$/);
    expect(typeof estimate.can_order_now).toBe("boolean");
  });

  it("answers a bad request with a TikiAPIError", async () => {
    const err = await client.generations.estimate({ model: "no-such-model" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TikiAPIError);
    expect((err as TikiAPIError).status).toBeGreaterThanOrEqual(400);
    expect((err as TikiAPIError).code).toBeTruthy();
    expect((err as TikiAPIError).requestId).toMatch(/^req_/);
  });
});
