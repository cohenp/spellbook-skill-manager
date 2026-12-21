import { packager } from "@electron/packager";
import { writeFile } from "node:fs/promises";
import electron from "electron/package.json" with { type: "json" };

const paths = await packager({
  dir: ".",
  out: "release",
  name: "Spellbook",
  platform: "win32",
  arch: "x64",
  electronVersion: electron.version,
  asar: true,
  overwrite: true,
  ignore: (path) => !/^\/(?:dist(?:\/|$)|demo(?:\/|$)|node_modules(?:\/|$)|package\.json$)/.test(path) && path !== "",
});
await writeFile("release/Open Spellbook.cmd", [
  "@echo off",
  'if exist "%~dp0Spellbook-win32-x64\\Spellbook.exe" (',
  '  start "" /D "%~dp0Spellbook-win32-x64" "%~dp0Spellbook-win32-x64\\Spellbook.exe"',
  ") else (",
  "  echo Spellbook's build folder is missing. Keep it beside this launcher.",
  "  pause",
  ")",
  "",
].join("\r\n"));
console.log(paths.join("\n"));
