import { describe, expect, it } from "vitest";

import { buildClientFilterQuery } from "../../../../src/context/clients/utils/client-filter-query";
import { EClientRole } from "../../../../src/context/shared/enums/clients-role.enum";

describe("buildClientFilterQuery", () => {
  it("returns an empty query without filters", () => {
    expect(buildClientFilterQuery({})).toEqual({});
  });

  it("matches the search term on name, email or CI, case-insensitively", () => {
    expect(
      buildClientFilterQuery({ name: "ana", email: "ana", CI: "ana", role: EClientRole.CLIENT }),
    ).toEqual({
      role: "User",
      $or: [
        { "userInfo.name": { $regex: "ana", $options: "i" } },
        { email: { $regex: "ana", $options: "i" } },
        { "userInfo.CI": { $regex: "ana", $options: "i" } },
      ],
    });
  });

  it("keeps the overdue definition: no available days left and enabled", () => {
    expect(buildClientFilterQuery({ overdue: true, disabled: true })).toEqual({
      availableDays: { $lte: 0 },
      disabled: false,
    });
  });

  it("filters clients without plan and by disabled flag", () => {
    expect(buildClientFilterQuery({ withoutPlan: true, disabled: false })).toEqual({
      planId: { $in: [undefined, undefined, ""] },
      disabled: false,
    });
  });
});
