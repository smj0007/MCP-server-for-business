import { build } from "esbuild";
import fs from "node:fs";
import path from "node:path";

const outdir = path.resolve("dist");

fs.mkdirSync(outdir, { recursive: true });

const result = await build({
  entryPoints: ["src/index.js"],
  outfile: path.join(outdir, "index.js"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node18",
  sourcemap: true,
  minify: true,
  logLevel: "info",
  banner: {
    js: "#!/usr/bin/env node",
  },
  // Keep Node built-ins external (default for platform=node), bundle deps for a single-file artifact.
  packages: "bundle",
});

console.log("Build complete:", result);
