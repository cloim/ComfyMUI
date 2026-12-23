import { spawn } from 'node:child_process';

// An on-disk PGlite folder holds about a thousand files, and deleting them can take longer
// than the test itself on Windows. A separate process does it so the result does not wait.
export function removeLater(dir: string) {
  spawn(
    process.execPath,
    ['-e', 'require("node:fs").rmSync(process.argv[1], { recursive: true, force: true })', dir],
    { detached: true, stdio: 'ignore', windowsHide: true },
  ).unref();
}
