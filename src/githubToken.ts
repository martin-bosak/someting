import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { config } from "./config.js";

// The platform-wide GitHub token, set on the admin Config page. Sites without
// their own deploy credentials clone https://github.com repos with it. Kept in
// a root-only file, like per-site credentials, so it stays out of the database
// dumps. The value is write-only: nothing renders or returns it.
const secretsDir = join(config.HOSTING_ROOT, "secrets");
const tokenPath = join(secretsDir, "github-token");

export type GlobalGithubTokenStatus = { configured: false } | { configured: true; hint: string; savedAt: Date };

export async function readGlobalGithubToken(): Promise<string | null> {
  try {
    return (await readFile(tokenPath, "utf8")).trim() || null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function getGlobalGithubTokenStatus(): Promise<GlobalGithubTokenStatus> {
  const token = await readGlobalGithubToken();
  if (!token) return { configured: false };
  return { configured: true, hint: token.slice(-4), savedAt: (await stat(tokenPath)).mtime };
}

export async function saveGlobalGithubToken(input: string) {
  const token = input.trim();
  if (!/^[A-Za-z0-9_-]{20,255}$/.test(token)) {
    throw new Error("That does not look like a GitHub token. Paste the whole token, without spaces.");
  }
  if (await isRejectedByGithub(token)) {
    throw new Error("GitHub rejected this token. It may be mistyped, expired or revoked. Nothing was saved.");
  }
  await mkdir(secretsDir, { recursive: true, mode: 0o700 });
  const temporary = `${tokenPath}.new`;
  await rm(temporary, { force: true });
  await writeFile(temporary, token, { mode: 0o600 });
  await rename(temporary, tokenPath);
}

export async function removeGlobalGithubToken() {
  await rm(tokenPath, { force: true });
}

/** Only a definite 401 blocks saving; GitHub being slow or unreachable does not. */
async function isRejectedByGithub(token: string) {
  try {
    const response = await fetch("https://api.github.com/user", {
      headers: { authorization: `Bearer ${token}`, "user-agent": "hosting-control-plane" },
      signal: AbortSignal.timeout(8000),
    });
    return response.status === 401;
  } catch {
    return false;
  }
}
