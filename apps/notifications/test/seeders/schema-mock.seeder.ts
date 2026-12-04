import { faker } from "@faker-js/faker";
import { z } from "zod";
import { fake, setFaker } from "zod-schema-faker/v4";

setFaker(faker);

export function generateMock<TSchema extends z.ZodType>(schema: TSchema): z.output<TSchema> {
  return fakeWithEveryFieldSet(schema) as z.output<TSchema>;
}

function fakeWithEveryFieldSet(schema: z.ZodType): unknown {
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable || schema instanceof z.ZodCatch || schema instanceof z.ZodDefault) {
    return fakeWithEveryFieldSet(schema.def.innerType as z.ZodType);
  }

  if (schema instanceof z.ZodObject) {
    return Object.fromEntries(Object.entries(schema.shape as Record<string, z.ZodType>).map(([key, value]) => [key, fakeWithEveryFieldSet(value)]));
  }

  if (schema instanceof z.ZodPipe && !(schema.def.out instanceof z.ZodTransform)) {
    return fakeWithEveryFieldSet(schema.def.out as z.ZodType);
  }

  if (schema instanceof z.ZodArray) {
    const itemCount = Math.max((fake(schema) as unknown[]).length, 1);
    return Array.from({ length: itemCount }, () => fakeWithEveryFieldSet(schema.element as z.ZodType));
  }

  return fake(schema);
}
