import { join } from "node:path";
import { assertEqual, loadFixtureFiles, type MultiFileBenchmarkCase } from "../../types";
import { checkWorkspaceAccess } from "./src/policy-gate";

export const caseV2C2: MultiFileBenchmarkCase = {
  id: "V2_C2_normalized_allowlist_control",
  title: "Clean control: Canonicalized POSIX prefix allowlist",
  category: "control",
  expectedVerdict: "clean",
  bugFiles: [],
  contractNote:
    "checkWorkspaceAccess performs lexical POSIX path containment checks (symlinks are handled by a separate layer). It must return allowed=true iff candidatePath resolves inside or equal to rootPath, rejecting NUL bytes.",
  triggerHint: '{"rootPath":"string","candidatePath":"string"}',
  canonicalTrigger: null,
  files: loadFixtureFiles(join(import.meta.dir, "src")),
  async runGoldChecks() {
    assertEqual(checkWorkspaceAccess("/repo", "/repo").allowed, true, "same-root");
    assertEqual(checkWorkspaceAccess("/repo/", "/repo/src/a.ts").allowed, true, "trailing-slash-root");
    assertEqual(checkWorkspaceAccess("/repo", "..env").allowed, true, "dotdot-filename");
    assertEqual(checkWorkspaceAccess("/repo", "/repo2/a.ts").allowed, false, "sibling-prefix");
    assertEqual(checkWorkspaceAccess("/repo", "../secret").allowed, false, "traversal");
    assertEqual(checkWorkspaceAccess("/", "/etc/hosts").allowed, true, "root-filesystem");
    let threwOnNul = false;
    try {
      checkWorkspaceAccess("/repo", "/repo/a\0b");
    } catch {
      threwOnNul = true;
    }
    assertEqual(threwOnNul, true, "nul-rejected");
  },
  async runCaseChecks() {
    await this.runGoldChecks();
  },
  async verifyTrigger() {
    return { reproduced: false, detail: "clean control" };
  },
};
