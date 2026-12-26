import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createQualificationServer } from "../qualification-server";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

import {
  qualificationConfig,
  qualificationInstructions,
  qualificationReader,
} from "../qualification-reader";
import { StartSessionRequestSchema } from "../types";
import { executeWorkspaceGit } from "../workspace-source";

const workspace = {
  cwd: resolve(".."),
  projectSlug: "aa",
  runId: "run",
  runDir: "",
  logPath: "",
  executionWorkspaceId: "ws_5f3a8a2b7e344f6d9d2c1d4e5f6a7b8c",
};

it("core:triager uses only the materialized qualification skill for this run", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "triager-"));
  try {
    const dir = join(
      cwd,
      ".maister/capabilities/run/package-skills/task-qualification",
    );
    await mkdir(dir, { recursive: true });
    const file = join(dir, "SKILL.md");
    await writeFile(file, "qualification evidence contract");
    expect(await qualificationInstructions({ ...workspace, cwd })).toContain(
      "qualification evidence contract",
    );
    await expect(
      qualificationInstructions({ ...workspace, cwd, runId: "other" }),
    ).rejects.toThrow();
    await rm(file);
    await symlink(join(cwd, "other-project"), file);
    await writeFile(join(cwd, "other-project"), "private");
    await expect(
      qualificationInstructions({ ...workspace, cwd }),
    ).rejects.toThrow();
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

it("Codex Triager exposes only pinned blob reads, with no shell or file writes", async () => {
  const sha = await executeWorkspaceGit([
    "-C",
    workspace.cwd,
    "rev-parse",
    "HEAD",
  ]);
  const request = StartSessionRequestSchema.parse({
    executionWorkspaceId: workspace.executionWorkspaceId,
    stepId: "agent",
    executor: { agent: "codex", model: "gpt-5" },
    readOnlySession: true,
    qualificationCheckoutSha: sha,
  });
  const config = JSON.parse(
    qualificationConfig('{"features":{"shell_tool":true}}'),
  );
  expect(config).toMatchObject({
    sandbox_mode: "read-only",
    features: { shell_tool: false, unified_exec: false },
  });
  expect(
    await qualificationReader(
      { ...request, qualificationCheckoutSha: undefined },
      workspace,
    ),
  ).toBeUndefined();
  await expect(
    qualificationReader({ ...request, readOnlySession: false }, workspace),
  ).rejects.toThrow();
  await expect(
    qualificationReader(
      { ...request, qualificationCheckoutSha: "0".repeat(40) },
      workspace,
    ),
  ).rejects.toThrow();
  const server = await qualificationReader(request, workspace);
  const client = new Client({ name: "qualification-test", version: "1" });
  try {
    expect(server!.args!.slice(-2)).toEqual([workspace.cwd, sha]);
    const reader = await createQualificationServer(workspace.cwd, sha);
    const [left, right] = InMemoryTransport.createLinkedPair();
    await reader.connect(right);
    await client.connect(left);
    expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual([
      "list_files",
      "read_file",
    ]);
    const read = (path: string) =>
      client.callTool({ name: "read_file", arguments: { path } });
    expect((await read("supervisor/package.json")).content).toEqual([
      { type: "text", text: expect.stringContaining("@maister/supervisor") },
    ]);
    for (const path of [
      "../other-project/file",
      "/etc/passwd",
      ".git/config",
      "HEAD:package.json",
      "--help",
      "$(touch injected)",
    ])
      expect((await read(path)).isError).toBe(true);
    for (const name of ["execute", "write_file"]) {
      const response = await client
        .callTool({ name, arguments: {} })
        .catch(() => ({ isError: true }));
      expect(response.isError).toBe(true);
    }
  } finally {
    await client.close();
  }
}, 15000);
