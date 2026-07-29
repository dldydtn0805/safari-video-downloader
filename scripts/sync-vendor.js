const fs = require("node:fs");
const path = require("node:path");
const esbuild = require("esbuild");

const root = path.resolve(__dirname, "..");
const vendorDirectory = path.join(root, "extension", "vendor");

fs.mkdirSync(vendorDirectory, { recursive: true });
fs.copyFileSync(
  require.resolve("mux.js/dist/mux-mp4.min.js"),
  path.join(vendorDirectory, "mux-mp4.min.js"),
);
fs.copyFileSync(
  require.resolve("mux.js/LICENSE"),
  path.join(vendorDirectory, "MUX_JS_LICENSE.txt"),
);

esbuild.buildSync({
  banner: {
    js: "/*! MP4Box.js 2.4.1 | BSD-3-Clause | https://github.com/gpac/mp4box.js */",
  },
  bundle: true,
  entryPoints: [path.join(root, "scripts", "vendor-mp4box-entry.js")],
  format: "iife",
  legalComments: "none",
  minify: true,
  outfile: path.join(vendorDirectory, "mp4box-browser.min.js"),
  platform: "browser",
  target: ["safari15"],
});
fs.copyFileSync(
  path.resolve(path.dirname(require.resolve("mp4box")), "..", "LICENSE"),
  path.join(vendorDirectory, "MP4BOX_JS_LICENSE.txt"),
);
