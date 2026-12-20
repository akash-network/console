import createError from "http-errors";

export const TEMPLATE_QUOTA_REACHED_ERROR_CODE = "template_quota_reached";

export type TemplateQuotaRefusal = {
  counted: "templates" | "versions";
  limit: number;
  /** The higher limit adding credits would lift the organization to, left out once it has paid. */
  paidLimit?: number;
};

const COUNTED_WORDS: Record<TemplateQuotaRefusal["counted"], string> = {
  templates: "templates",
  versions: "saved template versions"
};

export function createTemplateQuotaError({ counted, limit, paidLimit }: TemplateQuotaRefusal) {
  const reached = `Your organization reached its limit of ${limit.toLocaleString("en-US")} ${COUNTED_WORDS[counted]}.`;
  const remedy = paidLimit
    ? `Delete templates you no longer need, or add credits to raise the limit to ${paidLimit.toLocaleString("en-US")}.`
    : "Delete templates you no longer need to save new ones.";

  return createError(403, `${reached} ${remedy}`, {
    errorCode: TEMPLATE_QUOTA_REACHED_ERROR_CODE,
    data: { counted, limit, ...(paidLimit && { paidLimit }) }
  });
}
