// Builds the browser regression harness:
//   1. bundles the real annotation modules with the Obsidian stand-ins;
//   2. collects the stylesheets that make the page look like the user's own
//      Obsidian — app.css straight from the installed app bundle, the vault's
//      enabled snippets, the skin plugin — plus the vault's appearance settings.
// Usage: npm run build:harness   (then npm run serve:harness)
import { build } from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const harness = path.join(root, "scripts", "harness");
const dist = path.join(harness, "dist");
const vaultConfig = path.resolve(root, "..", "..");
fs.mkdirSync(dist, { recursive: true });
for (const file of ["index.html", "harness.css"]) {
    fs.copyFileSync(path.join(harness, file), path.join(dist, file));
}

await build({
    entryPoints: [path.join(harness, "harness.ts")],
    outfile: path.join(dist, "bundle.js"),
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2020",
    charset: "utf8",
    sourcemap: "inline",
    logLevel: "info",
    plugins: [
        {
            name: "obsidian-stand-ins",
            setup(pluginBuild) {
                const standIns = {
                    obsidian: "obsidian-shim.ts",
                    "ui/modals/tag-edit": "tag-edit-stub.ts",
                    "ui/reader/annotation-images": "annotation-images-stub.ts",
                };
                pluginBuild.onResolve(
                    { filter: /^(obsidian|ui\/modals\/tag-edit|ui\/reader\/annotation-images)$/ },
                    (args) => ({ path: path.join(harness, standIns[args.path]) }),
                );
            },
        },
    ],
});

/* ---------- Styles and appearance of the real vault ---------- */

// The asar archive: a JSON header, then the files back to back.
const asar = process.env.OBSIDIAN_ASAR ?? "D:/software_download/Obsidian/resources/obsidian.asar";
if (fs.existsSync(asar)) {
    const archive = fs.readFileSync(asar);
    const headerSize = archive.readUInt32LE(4);
    const jsonSize = archive.readUInt32LE(12);
    const header = JSON.parse(archive.subarray(16, 16 + jsonSize).toString("utf8"));
    const entry = header.files["app.css"];
    const start = 8 + headerSize + Number(entry.offset);
    fs.writeFileSync(path.join(dist, "obsidian-app.css"), archive.subarray(start, start + entry.size));
    console.log("extracted obsidian-app.css");
} else {
    console.warn(`Obsidian bundle not found at ${asar}; the page will have no base styles`);
}

const cssParts = [];
const readIfExists = (file, label) => {
    if (!fs.existsSync(file)) return;
    cssParts.push(`/* ---- ${label} ---- */\n${fs.readFileSync(file, "utf8")}`);
};
let appearance = {};
const appearanceFile = path.join(vaultConfig, "appearance.json");
if (fs.existsSync(appearanceFile)) {
    appearance = JSON.parse(fs.readFileSync(appearanceFile, "utf8"));
    for (const snippet of appearance.enabledCssSnippets ?? []) {
        readIfExists(path.join(vaultConfig, "snippets", `${snippet}.css`), `snippet: ${snippet}`);
    }
}
readIfExists(path.join(vaultConfig, "appearance.css"), "appearance.css");
const pluginsDir = path.join(vaultConfig, "plugins");
let gardenSkin;
if (fs.existsSync(pluginsDir)) {
    let enabled = [];
    try {
        enabled = JSON.parse(fs.readFileSync(path.join(vaultConfig, "community-plugins.json"), "utf8"));
    } catch {
        enabled = [];
    }
    for (const plugin of fs.readdirSync(pluginsDir)) {
        if (!enabled.includes(plugin)) continue;
        readIfExists(path.join(pluginsDir, plugin, "styles.css"), `plugin: ${plugin}`);
        if (plugin === "garden-skins") {
            try {
                gardenSkin = JSON.parse(
                    fs.readFileSync(path.join(pluginsDir, plugin, "data.json"), "utf8"),
                ).skin;
            } catch {
                gardenSkin = undefined;
            }
        }
    }
}
fs.writeFileSync(path.join(dist, "vault.css"), cssParts.join("\n\n"));
fs.writeFileSync(
    path.join(dist, "appearance.js"),
    `window.__appearance = ${JSON.stringify(appearance)};\nwindow.__gardenSkin = ${JSON.stringify(gardenSkin ?? null)};\n`,
);
console.log(`vault.css: ${cssParts.length} stylesheets`);
