/*
 * Checks the built app (apps/web/dist) for what keeps updates safe (replit.md, "App updates"): the service worker waits
 * to be told to take over and keeps the files the running version needs, and the app is what registers and tells it. The unit and browser tests can't see either: they
 * run without the build. Usage: node scripts/check-updates.mjs [build folder]
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import vm from "node:vm";

const dist = resolve(process.argv[2] ?? join(import.meta.dirname, "../apps/web/dist"));
const read = name => {
  if (existsSync(join(dist, name))) return readFileSync(join(dist, name), "utf8");
  console.error(`check-updates: ${join(dist, name)} is missing. Build the app first.`);
  process.exit(1);
};
const problems = [];

/** Runs sw.js with stand-ins for the browser and Workbox, counting its calls to skipWaiting (take over now) and noting what it keeps offline. */
let takeovers = 0;
const kept = new Set();
const precache = entries => { for (const entry of entries) kept.add(entry.url ?? entry); };
const skipWaiting = () => { takeovers++; return Promise.resolve(); };
const listeners = [];
const anything = new Proxy(function () {}, { get: (_target, name) => name === "skipWaiting" ? skipWaiting : name === "precacheAndRoute" ? precache : name === Symbol.toPrimitive ? () => "" : anything, apply: () => anything, construct: () => anything });
const self = {
  skipWaiting, location: { href: "https://app.example/sw.js" }, addEventListener: (type, listener) => listeners.push([type, listener]),
  define: (dependencies, factory) => factory(...dependencies.map(() => anything)),
};
vm.runInNewContext(read("sw.js"), { self, define: self.define, location: self.location, addEventListener: self.addEventListener, skipWaiting, URL, Promise });
const send = (type, event = {}) => { for (const [name, listener] of listeners) if (name === type) listener({ waitUntil() {}, ...event }); };
send("install");
if (takeovers) problems.push(`The service worker takes over by itself, which deletes the files of the page still running. Keep VitePWA's registerType "prompt" in apps/web/vite.config.ts.`);
takeovers = 0;
send("message", { data: { type: "SKIP_WAITING" } });
if (takeovers !== 1) problems.push(`The service worker ignores the SKIP_WAITING message, so "Update now" can't work.`);

// The engine, the PDF code and the pages have to go on loading after the server has only a newer version's files.
const ONLINE_ONLY = /^assets\/(anthropic|openai|heic-to)-[^/]*\.js$/; // vite.config.ts, globIgnores
const needed = ["index.html", ...readdirSync(join(dist, "assets")).filter(name => /\.(js|css)$/.test(name)).map(name => `assets/${name}`).filter(name => !ONLINE_ONLY.test(name))];
const left = needed.filter(name => !kept.has(name)), absent = [...kept].filter(name => !existsSync(join(dist, name)));
const charts = readdirSync(join(dist, "analyses")).filter(name => name.endsWith(".charts.json"));
if (!charts.length || charts.some(name => !kept.has(`analyses/${name}`))) problems.push("The service worker doesn't keep the built-in tables' charts (analyses/*.charts.json), so there'd be no rule after a miss offline.");
if (left.length) problems.push(`The service worker doesn't keep ${left.join(", ")}. After the next update, a page still running would lose what it hasn't loaded yet.`);
if (absent.length) problems.push(`The service worker lists files that aren't in the build, so it can't install: ${absent.join(", ")}.`);

// startUpdates() is the only code that listens for "controllerchange"; when nothing calls it, the build drops it.
const page = read("index.html");
const entry = /<script type="module"[^>]* src="\/([^"]+)"/.exec(page)?.[1];
const app = entry ? read(entry) : "";
if (!/["'`]\/sw\.js["'`]/.test(app) || !app.includes("controllerchange")) problems.push("The app doesn't register /sw.js or follow its updates. apps/web/src/main.tsx has to call startUpdates() in production.");
if (page.includes("registerSW.js")) problems.push("VitePWA registers the service worker too. Keep injectRegister: null, so only src/updates.ts does.");

for (const problem of problems) console.error(`check-updates: ${problem}`);
if (problems.length) process.exit(1);
console.log(`check-updates: a new version waits for the player, the app offers it, and all ${kept.size} files of the running one are kept.`);
