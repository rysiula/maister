import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { z } from "zod";

import { GIT_OBJECT_ID } from "../../runtime/wait-head";
import { executeWorkspaceGitBytes } from "./workspace-source";

export async function createQualificationServer(cwd: string, sha: string) {
  if (!cwd || !GIT_OBJECT_ID.test(sha))
    throw new Error("Missing qualification checkout");
  const git = (args: string[], maxBuffer: number) =>
    executeWorkspaceGitBytes(
      ["-C", cwd, "--no-replace-objects", "--no-lazy-fetch", ...args],
      { maxBuffer, timeout: 10000, ignoreGlobalConfig: true },
    );
  // Only regular blobs in this exact tree. Never pass model input to Git.
  const files = new Map<string, string>();
  const tree = await git(["ls-tree", "-rz", sha], 32 * 1024 * 1024);
  for (const line of tree.toString("utf8").split("\0")) {
    const match = /^100(?:644|755) blob ([a-f0-9]+)\t(.+)$/u.exec(line);
    if (
      match &&
      !match[2]
        .split("/")
        .some((part) =>
          /^\.(?:git|maister(?:-managed)?|env(?:\..*)?)$/i.test(part),
        )
    )
      files.set(match[2], match[1]);
  }
  const server = new McpServer({
    name: "maister_qualification",
    version: "1.0.0",
  });
  const annotations = {
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: false,
  };
  const result = (text: string, isError = false) => ({
    content: [{ type: "text" as const, text }],
    isError,
  });
  server.registerTool(
    "list_files",
    {
      description:
        "List up to 200 tracked paths at the pinned qualification SHA.",
      inputSchema: { offset: z.number().int().nonnegative().default(0) },
      annotations,
    },
    async ({ offset }) =>
      result(JSON.stringify([...files.keys()].slice(offset, offset + 200))),
  );
  server.registerTool(
    "read_file",
    {
      description:
        "Read a tracked UTF-8 file by exact repository-relative path.",
      inputSchema: { path: z.string() },
      annotations,
    },
    async ({ path }) => {
      const id = files.get(path);
      if (id) {
        try {
          const bytes = await git(["cat-file", "blob", id], 256 * 1024);
          if (!bytes.includes(0))
            return result(
              new TextDecoder("utf8", { fatal: true }).decode(bytes),
            );
        } catch {
          /* Do not disclose host paths or Git diagnostics. */
        }
      }
      return result("File unavailable", true);
    },
  );
  return server;
}
