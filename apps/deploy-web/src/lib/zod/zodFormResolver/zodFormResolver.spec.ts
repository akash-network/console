import type { ResolverOptions } from "react-hook-form";
import { describe, expect, it } from "bun:test";
import { z } from "zod";

import { zodFormResolver } from "./zodFormResolver";

describe(zodFormResolver.name, () => {
  it("resolves the schema's parsed values", async () => {
    const resolver = zodFormResolver<FormValues>(schema);

    const result = await resolver({ name: "  web  " }, undefined, resolverOptions());

    expect(result).toEqual({ values: { name: "web" }, errors: {} });
  });

  it("resolves the schema's issues as field errors", async () => {
    const resolver = zodFormResolver<FormValues>(schema);

    const result = await resolver({ name: "   " }, undefined, resolverOptions());

    expect(result.values).toEqual({});
    expect(result.errors.name?.message).toBe("Name is required.");
  });

  const schema = z.object({ name: z.string().trim().min(1, { message: "Name is required." }) });

  type FormValues = z.output<typeof schema>;

  function resolverOptions(): ResolverOptions<FormValues> {
    return { fields: {}, shouldUseNativeValidation: false };
  }
});
