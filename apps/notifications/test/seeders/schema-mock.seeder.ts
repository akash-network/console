import { type z, ZodCatch, ZodNullable, ZodOptional, type ZodTypeAny } from "zod";
import { Fixture, Generator } from "zod-fixture";

const INNER_TYPE_GENERATORS = [
  Generator({ schema: ZodOptional, output: ({ def, transform, context }) => transform.fromSchema(def.innerType, context) }),
  Generator({ schema: ZodNullable, output: ({ def, transform, context }) => transform.fromSchema(def.innerType, context) }),
  Generator({ schema: ZodCatch, output: ({ def, transform, context }) => transform.fromSchema(def.innerType, context) })
];

export function generateMock<TSchema extends ZodTypeAny>(schema: TSchema): z.infer<TSchema> {
  return new Fixture().extend(INNER_TYPE_GENERATORS).fromSchema(schema);
}
