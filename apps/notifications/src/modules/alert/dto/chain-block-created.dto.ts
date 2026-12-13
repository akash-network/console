import { createZodDto } from "nestjs-zod";
import { z } from "zod";

const ChainBlockCreatedSchema = z.object({
  height: z.coerce.number()
});

export class ChainBlockCreatedDto extends createZodDto(ChainBlockCreatedSchema) {}
