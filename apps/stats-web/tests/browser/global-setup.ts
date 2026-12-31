import { startApiStub } from "./api-stub/api-stub";

export default async function globalSetup() {
  return await startApiStub();
}
