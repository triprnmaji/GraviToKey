import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Opens an HTTP(S) URL in the OS default browser without shell-escaping bugs
 * (specifically avoiding Windows cmd.exe `&` query-string truncation).
 */
export function openUrlInSystemBrowser(url: string): void {
  if (!/^https?:\/\//i.test(url)) {
    return;
  }

  if (process.platform === "win32") {
    const child = spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-WindowStyle",
        "Hidden",
        "-Command",
        "Start-Process -FilePath $env:AGY_OPEN_URL",
      ],
      {
        env: { ...process.env, AGY_OPEN_URL: url },
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      },
    );
    child.unref();
    return;
  }

  const opener = process.platform === "darwin" ? "open" : "xdg-open";
  const child = spawn(opener, [url], {
    detached: true,
    stdio: "ignore",
  });
  child.unref();
}

export interface BrowserShimHandle {
  browserEnvValue: string | null;
  cleanup: () => void;
}

/**
 * On POSIX systems, creates a safe BROWSER wrapper that reports the OAuth URL
 * to the local UI and forwards to `open` / `xdg-open`.
 *
 * On Windows, returns `browserEnvValue: null` so `agy acp` uses its native
 * Windows browser launcher (`.cmd` wrappers on Windows split unquoted `&`
 * characters in OAuth query strings).
 */
export function createBrowserShim(callbackEndpoint: string): BrowserShimHandle {
  if (process.platform === "win32") {
    return {
      browserEnvValue: null,
      cleanup: () => {},
    };
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-acp-browser-"));
  const scriptPath = path.join(dir, "open-browser.mjs");
  const wrapperPath = path.join(dir, "open-browser.sh");

  const scriptSource = `
import { spawn } from "node:child_process";

const targetUrl = process.argv[2] || "";
const callbackEndpoint = ${JSON.stringify(callbackEndpoint)};

async function notifyServer(url) {
  if (!url || !callbackEndpoint) return;
  try {
    await fetch(callbackEndpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url }),
      signal: AbortSignal.timeout(1500),
    });
  } catch {
    // Best-effort notification to the local web UI
  }
}

function launchDefaultBrowser(url) {
  if (!/^https?:\\/\\//i.test(url)) return;
  const cmd = process.platform === "darwin" ? "open" : "xdg-open";
  const child = spawn(cmd, [url], {
    detached: true,
    stdio: "ignore",
  });
  child.unref();
}

await notifyServer(targetUrl);
launchDefaultBrowser(targetUrl);
`;

  fs.writeFileSync(scriptPath, scriptSource.trimStart(), "utf8");
  const shContent = `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`;
  fs.writeFileSync(wrapperPath, shContent, { encoding: "utf8", mode: 0o755 });

  return {
    browserEnvValue: wrapperPath,
    cleanup: () => {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup errors
      }
    },
  };
}
