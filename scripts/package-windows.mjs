import { packager } from "@electron/packager";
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
  ignore: (path) => !/^\/(?:dist(?:\/|$)|node_modules(?:\/|$)|package\.json$)/.test(path) && path !== "",
});
console.log(paths.join("\n"));
