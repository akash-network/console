import { bootstrapEntry } from "./bootstrap-entry";

void bootstrapEntry(() => import("./import-legacy-history-app.ts")).then(app => app.run(process.argv.slice(2)));
