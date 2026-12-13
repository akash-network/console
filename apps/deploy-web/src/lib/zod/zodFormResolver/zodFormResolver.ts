import type { FieldValues, Resolver } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import type { z } from "zod";

/** zod 4 types defaulted and coerced fields loosely on input, but these forms seed every field with complete values, so the resolver is typed by the form's values. */
export function zodFormResolver<TFormValues extends FieldValues>(schema: z.ZodType<FieldValues, FieldValues>): Resolver<TFormValues> {
  return zodResolver(schema) as unknown as Resolver<TFormValues>;
}
