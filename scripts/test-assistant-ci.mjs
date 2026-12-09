import { spawnSync } from "node:child_process";

// The existing CI job runs test:meta before its normal production build.
// Keep browser setup out of local unit-test runs.
if (process.env.GITHUB_ACTIONS === "true") {
  const steps = [
    ["npx", ["playwright", "install", "--with-deps", "--only-shell", "chromium"]],
    ["npm", ["run", "build"]],
    ["npm", ["run", "test:assistant"]],
  ];
  for (const [command, args] of steps) {
    const result = spawnSync(command, args, {
      stdio: "inherit",
      env: { ...process.env, NEXT_PUBLIC_DEMO_MODE: "true" },
    });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status ?? 1);
  }
}
