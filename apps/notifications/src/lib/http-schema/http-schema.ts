import type { ZodArray, ZodObject, ZodRawShape, ZodTypeAny } from "zod";
import { z } from "zod";

const MAX_PAGE_SIZE = 1000;

/** zod 4 cannot express a Date in JSON Schema, so the docs keep the untyped schema they always showed while responses still require a Date. */
export const serializedDateSchema = z.unknown().pipe(z.date());

/** zod 3's datetime pattern, which also takes minute precision (`T14:30Z`) that zod 4's `z.iso.datetime()` refuses. */
const ZOD3_DATETIME_PATTERN =
  /^((\d\d[2468][048]|\d\d[13579][26]|\d\d0[48]|[02468][048]00|[13579][26]00)-02-29|\d{4}-((0[13578]|1[02])-(0[1-9]|[12]\d|3[01])|(0[469]|11)-(0[1-9]|[12]\d|30)|(02)-(0[1-9]|1\d|2[0-8])))T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?(Z)$/;

export const isoDateTimeSchema = z.stringFormat("datetime", ZOD3_DATETIME_PATTERN);

export const paginationSchema = z.object({
  page: z.number().min(0),
  limit: z.number().min(0).max(MAX_PAGE_SIZE),
  total: z.number().min(0),
  totalPages: z.number().min(0),
  hasNextPage: z.boolean(),
  hasPreviousPage: z.boolean()
});

export const toPaginatedResponse = <T extends ZodTypeAny>(schema: T): ZodObject<{ data: ZodArray<T>; pagination: typeof paginationSchema }> =>
  z.object({ data: z.array(schema), pagination: paginationSchema });

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().positive().safe().optional(),
  limit: z.coerce.number().int().positive().max(MAX_PAGE_SIZE).optional()
});

export function toPaginatedQuery(): typeof paginationQuerySchema;
export function toPaginatedQuery<T extends ZodRawShape>(schema: T): z.ZodIntersection<z.ZodObject<T>, typeof paginationQuerySchema>;
export function toPaginatedQuery<T extends ZodRawShape>(
  schema?: T
): typeof paginationQuerySchema | z.ZodIntersection<z.ZodObject<T>, typeof paginationQuerySchema> {
  return schema ? z.intersection(z.object(schema), paginationQuerySchema) : paginationQuerySchema;
}
