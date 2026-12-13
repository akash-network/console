import { z } from "zod";

/** zod 3's datetime pattern, which also takes minute precision (`T14:30Z`) that zod 4's `z.iso.datetime()` refuses. */
const ZOD3_DATETIME_PATTERN =
  /^((\d\d[2468][048]|\d\d[13579][26]|\d\d0[48]|[02468][048]00|[13579][26]00)-02-29|\d{4}-((0[13578]|1[02])-(0[1-9]|[12]\d|3[01])|(0[469]|11)-(0[1-9]|[12]\d|30)|(02)-(0[1-9]|1\d|2[0-8])))T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?(Z)$/;

export function isoDateTime(): z.ZodCustomStringFormat<"datetime"> {
  return z.stringFormat("datetime", ZOD3_DATETIME_PATTERN);
}
