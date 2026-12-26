import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { createQualificationServer } from "../src/qualification-server";

const [cwd, sha] = process.argv.slice(2);
const server = await createQualificationServer(cwd, sha);
await server.connect(new StdioServerTransport());
