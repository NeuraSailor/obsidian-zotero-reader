// Static file server for the regression harness (no dependencies).
// Serves the plugin directory so that the page can load the plugin's real
// styles.css next to the generated bundle.
// Usage: npm run serve:harness   →  http://127.0.0.1:8765/scripts/harness/dist/index.html
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const port = Number(process.env.HARNESS_PORT ?? 8765);
const types = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".woff2": "font/woff2",
    ".ttf": "font/ttf",
};

http
    .createServer((request, response) => {
        const pathname = decodeURIComponent(new URL(request.url ?? "/", "http://x").pathname);
        const file = path.join(root, pathname);
        if (!file.startsWith(root) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
            response.writeHead(404).end("not found");
            return;
        }
        response.writeHead(200, {
            "Content-Type": types[path.extname(file)] ?? "application/octet-stream",
            "Cache-Control": "no-store",
        });
        fs.createReadStream(file).pipe(response);
    })
    .listen(port, "127.0.0.1", () => {
        console.log(`harness: http://127.0.0.1:${port}/scripts/harness/dist/index.html`);
    });
