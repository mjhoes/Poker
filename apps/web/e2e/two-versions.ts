import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";

const TYPES: Record<string, string> = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".bin": "application/octet-stream",
};
type Build = Map<string, Buffer>;

/** The production build's own files (the large analysis files are read from disk when asked for). */
function readBuild(root: string): Build {
  const files: Build = new Map();
  for (const name of readdirSync(root, { recursive: true }) as string[]) {
    const path = name.replaceAll("\\", "/");
    if (path.endsWith(".map") || path.startsWith("analyses/") || path.startsWith("licenses/") || statSync(join(root, name)).isDirectory()) continue;
    files.set(`/${path}`, readFileSync(join(root, name)));
  }
  return files;
}
/**
 * The same app as the next deploy would leave it: every script and stylesheet under a new hashed name (the old names are
 * gone from the server), a service worker that lists the new files, and "V2" in the footer's build stamp. Made by
 * renaming, because a second real build would take half a minute.
 */
function nextBuild(build: Build): Build {
  const renames = [...build.keys()].flatMap(path => {
    const match = /^\/assets\/(.+-)[\w-]{8}\.(js|css)$/.exec(path);
    return match ? [[path.slice("/assets/".length), `${match[1]}NEXTHASH.${match[2]}`] as const] : [];
  }).map(([from, to], index) => [from, to.replace("NEXTHASH", `NEXT${String(index).padStart(4, "0")}`)] as const);
  const next: Build = new Map();
  for (const [path, body] of build) {
    let name = path, content = body;
    for (const [from, to] of renames) if (path === `/assets/${from}`) name = `/assets/${to}`;
    if (/\.(js|css|html)$/.test(path)) {
      let text = body.toString("utf8");
      for (const [from, to] of renames) text = text.replaceAll(from, to);
      text = text.replaceAll("BUILD ${", "BUILD V2 ${").replace(/(url:"index\.html",revision:")[^"]+/, "$1v2");
      content = Buffer.from(text);
    }
    next.set(name, content);
  }
  return next;
}

/** Serves the build in `root` as a static host would, on a port of its own, until `deploy()` replaces it with the next version. */
export async function serveTwoVersions(root: string) {
  if (!existsSync(join(root, "sw.js"))) throw new Error("Build the app first: pnpm --filter @perfect-draw/web build");
  const first = readBuild(root), second = nextBuild(first);
  let live = first;
  const missing: string[] = [];
  const server = createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname);
    const name = path === "/" ? "/index.html" : path;
    const file = join(root, name);
    const body = live.get(name) ?? (/^\/analyses\/[\w.]+$/.test(name) && existsSync(file) ? readFileSync(file) : undefined);
    if (!body) { missing.push(name); response.writeHead(404, { "content-type": "text/plain" }).end("Not found"); return; }
    response.writeHead(200, { "content-type": TYPES[extname(name)] ?? "text/plain", "cache-control": "no-store" }).end(body);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    /** Requests for files the live version doesn't have. */ missing,
    /** The first version's name for a file, such as `asset("strategy-pdf")`. */
    asset: (name: string) => [...first.keys()].find(path => path.startsWith(`/assets/${name}-`) && path.endsWith(".js"))!,
    deploy: () => { live = second; },
    close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
