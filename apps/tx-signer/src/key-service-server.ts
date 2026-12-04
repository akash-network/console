import { bootstrapKeyService } from "./key-service";

void bootstrapKeyService().catch(error => {
  console.error("Failed to bootstrap the key service", error);
  process.exitCode = 1;
});
