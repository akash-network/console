import { createZodDto } from "nestjs-zod";
import { z } from "zod";

const ClosureAlertsDueSchema = z.object({
  notificationChannelId: z.guid()
});

export class ClosureAlertsDueDto extends createZodDto(ClosureAlertsDueSchema) {}
