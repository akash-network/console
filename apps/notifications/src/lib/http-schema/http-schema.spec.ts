import { describe, expect, it } from "bun:test";

import { isoDateTimeSchema, paginationQuerySchema, toPaginatedQuery } from "./http-schema";

describe("paginationQuerySchema", () => {
  it("coerces page and limit from query strings", () => {
    expect(paginationQuerySchema.parse({ page: "2", limit: "1000" })).toEqual({ page: 2, limit: 1000 });
  });

  it("leaves omitted page and limit undefined", () => {
    expect(paginationQuerySchema.parse({})).toEqual({});
  });

  it.each(["0", "-1", "1.5", "Infinity", "9007199254740992", "abc"])("rejects page %s", page => {
    expect(paginationQuerySchema.safeParse({ page }).success).toBe(false);
  });

  it.each(["0", "-1", "1.5", "1001", "abc"])("rejects limit %s", limit => {
    expect(paginationQuerySchema.safeParse({ limit }).success).toBe(false);
  });

  it("applies the same bounds when combined with route filters", () => {
    const schema = toPaginatedQuery({});

    expect(schema.safeParse({ limit: "-1" }).success).toBe(false);
    expect(schema.parse({ page: "1", limit: "10" })).toEqual({ page: 1, limit: 10 });
  });
});

describe("isoDateTimeSchema", () => {
  it.each(["2027-10-18T14:30Z", "2027-10-18T14:30:00Z", "2027-10-18T14:30:00.123456Z", "2028-02-29T00:00:00Z"])("accepts %s", value => {
    expect(isoDateTimeSchema.safeParse(value).success).toBe(true);
  });

  it.each(["2027-10-18T14:30:00+02:00", "2027-02-29T00:00:00Z", "2027-10-18 14:30:00Z", "2027-10-18T24:00Z", "2027-10-18"])("rejects %s", value => {
    expect(isoDateTimeSchema.safeParse(value).success).toBe(false);
  });
});
