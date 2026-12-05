import { describe, expect, it } from "bun:test";
import { z } from "zod";

import { invalidTypeError } from "./invalidTypeError";

describe(invalidTypeError.name, () => {
  it("reports a value of the wrong type with the given message", () => {
    const schema = z.number({ error: invalidTypeError("CPU count is required.") });

    expect(schema.safeParse(NaN).error?.issues.map(issue => issue.message)).toEqual(["CPU count is required."]);
  });

  it("leaves a missing value to the default message", () => {
    const schema = z.number({ error: invalidTypeError("CPU count is required.") });

    expect(schema.safeParse(undefined).error?.issues.map(issue => issue.message)).toEqual(["Required"]);
  });

  it("leaves the schema's checks to their own messages", () => {
    const schema = z.number({ error: invalidTypeError("CPU count is required.") }).min(1);

    expect(schema.safeParse(0).error?.issues.map(issue => issue.message)).toEqual(["Number must be greater than or equal to 1"]);
  });

  it("answers only invalid type issues", () => {
    expect(invalidTypeError("CPU count is required.")({ code: "custom", input: "x" })).toBeUndefined();
  });
});
