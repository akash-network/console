import "reflect-metadata";

import { afterAll } from "bun:test";
import { container } from "tsyringe";

afterAll(async () => {
  try {
    await container.dispose();
  } catch {
    // could be disposed in tests
  }
});
