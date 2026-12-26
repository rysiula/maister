import type { WorkspaceResolution } from "./workspace-registry";
import type { McpServerInput, StartSessionRequest } from "./types";

import { fileURLToPath } from "node:url";
import { captureWorkspaceFileRoot } from "./workspace-file-root";
import { readConfinedWorkspaceFile } from "./prompt-confinement";

import { skillViewIntegrityFailure } from "./package-skill-home";
import { SupervisorError } from "./types";
import { executeWorkspaceGit } from "./workspace-source";

export async function qualificationReader(
  request: StartSessionRequest,
  workspace: WorkspaceResolution,
): Promise<McpServerInput | undefined> {
  const sha = request.qualificationCheckoutSha;
  if (!sha) return;
  const name = "maister_qualification";
  if (
    !request.readOnlySession ||
    request.stepId !== "agent" ||
    request.executor.agent !== "codex" ||
    (request.runner && request.runner.adapter !== "codex") ||
    request.mcpServers?.some((server) => server.name === name) ||
    (workspace.ownershipKind === "host_owned" && !workspace.readOnlyCheckout) ||
    (await executeWorkspaceGit(
      ["-C", workspace.cwd, "--no-replace-objects", "rev-parse", "HEAD"],
      { ignoreGlobalConfig: true },
    )) !== sha
  )
    throw new SupervisorError("PRECONDITION", "Invalid qualification checkout");

  const script = import.meta.url.endsWith(".ts")
    ? [
        "--import",
        import.meta.resolve("tsx"),
        fileURLToPath(
          new URL("../scripts/qualification-reader.ts", import.meta.url),
        ),
      ]
    : [fileURLToPath(new URL("./qualification-reader.mjs", import.meta.url))];
  return {
    name,
    transport: "stdio",
    command: process.execPath,
    args: [...script, workspace.cwd, sha],
  };
}

export async function qualificationInstructions(
  workspace: WorkspaceResolution,
  preparedHome?: string,
) {
  const slug = "task-qualification";
  if (
    workspace.addressedPackageSkills &&
    (!preparedHome ||
      !workspace.addressedPackageSkills.some((s) => s.slug === slug))
  )
    throw skillViewIntegrityFailure();
  const directory = preparedHome ?? workspace.cwd;
  const relativePath = preparedHome
    ? "skills/task-qualification/SKILL.md"
    : `.maister/capabilities/${workspace.runId}/package-skills/task-qualification/SKILL.md`;
  try {
    const { bytes } = await readConfinedWorkspaceFile({
      root: await captureWorkspaceFileRoot(directory, directory),
      relativePath,
      maxBytes: 256 * 1024,
    });
    const text = bytes.toString("utf8");
    if (!text.trim()) throw skillViewIntegrityFailure();
    return [
      "The complete packaged task-qualification/SKILL.md is supplied below. Use this copy directly.",
      "Use maister_qualification list_files and read_file for pinned repository evidence. No shell.",
      text,
    ].join("\n\n");
  } catch (error) {
    throw skillViewIntegrityFailure(error);
  }
}

export function qualificationConfig(raw?: string) {
  const config = JSON.parse(raw || "{}");
  delete config["features.shell_tool"];
  delete config["features.unified_exec"];
  return JSON.stringify({
    ...config,
    sandbox_mode: "read-only",
    approval_policy: "on-request",
    features: { ...config.features, shell_tool: false, unified_exec: false },
  });
}
