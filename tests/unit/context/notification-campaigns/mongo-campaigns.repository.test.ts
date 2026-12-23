import sift from "sift";
import { describe, expect, it, vi } from "vitest";

import { removeTransition } from "../../../../src/context/notification-campaigns/repositories/campaign-queries";
import { MongoCampaignsRepository } from "../../../../src/context/notification-campaigns/repositories/mongo-campaigns.repository";

const CLIENT = "64b0000000000000000000a1";
const OPEN = "64c0000000000000000000b1";
const CLOSED = "64c0000000000000000000b2";
const FILTERS = { reason: "inactivity", source: "automatic", status: "open" } as any;
const transition = removeTransition({ id: "system", name: "Sistema" }, new Date("2026-12-21T15:00:00.000Z"));

/** Model double over plain rows: evaluates the queries the repository sends. ObjectIds are compared as strings. */
function model(rows: any[]) {
  const matching = (query: any) => rows.filter(sift(JSON.parse(JSON.stringify(query))));
  return {
    find: vi.fn((query: any) => ({
      distinct: (field: string) => ({ exec: async () => [...new Set(matching(query).map((row) => row[field]))] }),
    })),
    updateMany: vi.fn((query: any, _update: any) => ({ exec: async () => ({ modifiedCount: matching(query).length }) })),
  };
}

function repositoryWith(recipients: any[]) {
  const campaigns = model([
    { _id: OPEN, reason: "inactivity", source: "automatic", status: "open" },
    { _id: CLOSED, reason: "inactivity", source: "automatic", status: "closed" },
  ]);
  const recipientModel = model(recipients);
  return { recipientModel, campaigns, repository: new MongoCampaignsRepository(campaigns as never, recipientModel as never) };
}

describe("MongoCampaignsRepository.applyClientTransition", () => {
  it("updates only the client's guarded recipients in the selected campaigns", async () => {
    const { repository, recipientModel } = repositoryWith([
      { campaignId: OPEN, clientId: CLIENT, status: "pending" },
      { campaignId: CLOSED, clientId: CLIENT, status: "pending" },
      { campaignId: OPEN, clientId: "64b0000000000000000000a2", status: "pending" },
    ]);

    expect(await repository.applyClientTransition(CLIENT, FILTERS, transition)).toBe(1);

    const [query, update] = recipientModel.updateMany.mock.calls[0];
    expect(JSON.parse(JSON.stringify(query))).toEqual({
      clientId: CLIENT,
      status: "pending",
      campaignId: { $in: [OPEN] },
    });
    expect(update).toBe(transition.update);
  });

  it("writes nothing when the client has no matching recipient or the id is invalid", async () => {
    const { repository, recipientModel, campaigns } = repositoryWith([
      { campaignId: OPEN, clientId: CLIENT, status: "sent" },
    ]);

    expect(await repository.applyClientTransition(CLIENT, FILTERS, transition)).toBe(0);
    expect(await repository.applyClientTransition("not-an-id", FILTERS, transition)).toBe(0);
    expect(campaigns.find).not.toHaveBeenCalled();
    expect(recipientModel.updateMany).not.toHaveBeenCalled();
  });
});
