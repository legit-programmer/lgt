// Stamp one release version into the app's manifests before a CI build.
// Usage: node scripts/set-version.mjs 1.2.3
// Tauri derives the Windows installer version and the Android versionName and
// versionCode (major * 1000000 + minor * 1000 + patch) from tauri.conf.json.
import { readFileSync, writeFileSync } from "node:fs";

const version = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) {
  console.error(`Expected a MAJOR.MINOR.PATCH version, got ${JSON.stringify(version)}`);
  process.exit(1);
}

for (const path of ["desktop/src-tauri/tauri.conf.json", "desktop/package.json"]) {
  const text = readFileSync(path, "utf8");
  const updated = text.replace(/("version"\s*:\s*)"[^"]*"/, `$1"${version}"`);
  if (updated === text && !text.includes(`"version": "${version}"`)) {
    console.error(`No version field found in ${path}`);
    process.exit(1);
  }
  writeFileSync(path, updated);
  console.log(`${path}: ${version}`);
}
