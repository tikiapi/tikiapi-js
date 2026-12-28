// Puts a "generated" note on top of src/generated/openapi.ts after `npm run gen`.
import { readFileSync, writeFileSync } from "node:fs";

const file = new URL("../src/generated/openapi.ts", import.meta.url);
const body = readFileSync(file, "utf8").replace(/^\/\/ Generated from[^\n]*\n\/\/ Do not edit[^\n]*\n\n/, "");
writeFileSync(file, `// Generated from https://api.tikiapi.com/openapi.json by \`npm run gen\` (openapi-typescript).\n// Do not edit by hand: run \`npm run gen\` again when the API changes.\n\n${body}`);
