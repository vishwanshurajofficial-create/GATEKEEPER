#!/usr/bin/env node
// Container harness. Runs INSIDE the container, ships with the image (never from the repository).
//
// The repository snapshot is mounted read-only at /work. Vitest and its tooling need a writable
// tree, so this copies the snapshot and the pre-installed dependency tree into the container's
// tmpfs, then runs the requested command with an exact argument array.
//
// It executes nothing from the repository itself: only the argv this harness was given.
import { spawn } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync
} from "node:fs";
import { homedir } from "node:os";

// The work tree must not be created under a world-writable directory such as /tmp: any local user
// could pre-plant a symlink or read the copied sources. The image provisions an app-owned root at
// /var/lib/gatekeeper/work (0700, owned by uid 1000); on a developer machine the harness falls back
// to ~/.gatekeeper/work, which the app owns and nobody else can enter.
function applicationOwnedRoot() {
  const candidates = [
    process.env.GATEKEEPER_WORK_ROOT,
    "/var/lib/gatekeeper/work",
    `${homedir()}/.gatekeeper/work`
  ].filter((dir) => typeof dir === "string" && dir !== "");

  for (const dir of candidates) {
    try {
      // `recursive` is idempotent; 0700 keeps the root private even when we created it ourselves.
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      chmodSync(dir, 0o700);
      return dir;
    } catch {
      // Not writable here; try the next candidate.
    }
  }
  process.stderr.write("[harness] no private work root is available\n");
  process.exit(78);
}

// `mkdtempSync` creates a unique name atomically inside a root only this uid can write, so neither a
// predictable path nor a pre-planted symlink can redirect the copy or read the tree.
const WORK = mkdtempSync(`${applicationOwnedRoot()}/run-`);
chmodSync(WORK, 0o700);

function cleanUp() {
  try {
    rmSync(WORK, { recursive: true, force: true });
  } catch {
    // Nothing further can be done at exit; the container's work root is discarded with it.
  }
}
process.on("exit", cleanUp);
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    cleanUp();
    process.exit(128 + (signal === "SIGTERM" ? 15 : 2));
  });
}
const DEPS = "/opt/deps/node_modules";
const BIN = `${WORK}/node_modules/.bin`;

cpSync("/work", WORK, { recursive: true, dereference: false });
// Symlinks are preserved, not dereferenced: `.bin/vitest` must stay a link to `../vitest/vitest.mjs`,
// because dereferencing turns it into a file whose relative imports resolve from `.bin/` and fail.
if (existsSync(DEPS) && !existsSync(`${WORK}/node_modules`)) {
  cpSync(DEPS, `${WORK}/node_modules`, { recursive: true, dereference: false });
}

// The copied sources and HOME contents are private to this uid: regular files 0600. Executables keep
// their mode and are restored below. `lstatSync` is deliberate — chmod must never follow a symlink
// out of the work tree.
function hardenTree(dir) {
  for (const name of readdirSync(dir)) {
    const path = `${dir}/${name}`;
    let stat;
    try {
      stat = lstatSync(path);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) {
      continue;
    }
    if (stat.isDirectory()) {
      chmodSync(path, 0o700);
      hardenTree(path);
    } else if (stat.isFile() && (stat.mode & 0o111) === 0) {
      chmodSync(path, 0o600);
    }
  }
}
hardenTree(WORK);

// The copy does not always carry the executable bit, and a missing +x surfaces as npx's
// "sh: vitest: Permission denied" (exit 126). `statSync`/`chmodSync` follow the symlink, so this
// restores the mode on the real binary in each package, not on the link.
if (existsSync(BIN)) {
  for (const name of readdirSync(BIN)) {
    const path = `${BIN}/${name}`;
    try {
      if (statSync(path).isFile()) {
        chmodSync(path, 0o755);
      }
    } catch {
      // A broken entry is not this harness's problem; the command below will report it.
    }
  }
}

const argv = process.argv.slice(2);
if (argv.length === 0) {
  process.stderr.write("[harness] no test command was supplied\n");
  process.exit(78);
}

// Offline npx: resolve the package binary ourselves instead of shelling out to npx, so no `sh`
// shim sits between this harness and the test runner.
let command = argv[0];
let args = argv.slice(1);
if (command === "npx" || command === "npm") {
  const rest = args.filter((arg) => !arg.startsWith("--no-install"));
  const binary = rest[0];
  const resolved = `${BIN}/${binary}`;
  if (!binary || !existsSync(resolved)) {
    process.stderr.write(`[harness] '${binary ?? ""}' is not installed in this image\n`);
    process.exit(127);
  }
  command = resolved;
  args = rest.slice(1);
}

const child = spawn(command, args, {
  cwd: WORK,
  stdio: ["ignore", "inherit", "inherit"],
  shell: false,
  env: { PATH: `${BIN}:/usr/local/bin:/usr/bin:/bin`, HOME: WORK, CI: "true", NODE_ENV: "test" }
});

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => child.kill(signal));
}

child.on("error", (error) => {
  process.stderr.write(`[harness] could not start '${command}': ${error.message}\n`);
  process.exit(127);
});

child.on("close", (code, signal) => {
  if (signal) {
    process.stderr.write(`[harness] test command terminated by ${signal}\n`);
    process.exit(137);
  }
  process.exit(code ?? 1);
});
