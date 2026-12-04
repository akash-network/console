import type { ZodArray, ZodObject, ZodRawShape, ZodTypeAny } from "zod";
import { z } from "zod";

const MAX_PAGE_SIZE = 1000;

/** zod 4 cannot express a Date in JSON Schema, so the docs keep the untyped schema they always showed while responses still require a Date. */
export const serializedDateSchema = z.unknown().pipe(z.date());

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
