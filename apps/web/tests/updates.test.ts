import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Stand-ins for the browser's service worker objects, with the events and fields the app reads. */
class FakeWorker extends EventTarget {
  postMessage = vi.fn();
  constructor(public state = "installing") { super(); }
  become(state: string) { this.state = state; this.dispatchEvent(new Event("statechange")); }
}
class FakeRegistration extends EventTarget {
  installing: FakeWorker | null = null; waiting: FakeWorker | null = null; active: FakeWorker | null = null;
  update = vi.fn(async () => undefined);
  /** The browser found a new version and started downloading it. */
  find() { this.installing = new FakeWorker(); this.dispatchEvent(new Event("updatefound")); return this.installing; }
  finish() { const next = this.installing!; this.installing = null; this.waiting = next; next.become("installed"); return next; }
}
class FakeContainer extends EventTarget {
  controller: FakeWorker | null = null; registration = new FakeRegistration();
  register = vi.fn(async () => this.registration);
  takeOver(worker: FakeWorker) { this.registration.waiting = null; this.registration.active = this.controller = worker; this.dispatchEvent(new Event("controllerchange")); }
}
const page = Object.assign(new EventTarget(), { readyState: "complete", visibilityState: "visible", dialog: null as unknown, querySelector: () => page.dialog });
const settle = () => vi.advanceTimersByTimeAsync(0);
const reload = vi.fn();

/** A fresh copy of the module: its state lasts as long as the page. `installed` is a page opened from an installed version. */
async function start({ installed = true, container = new FakeContainer() } = {}) {
  if (installed) container.registration.active = container.controller = new FakeWorker("activated");
  const updates = await import("../src/updates");
  updates.startUpdates(container as unknown as ServiceWorkerContainer, reload);
  await settle();
  return { updates, container, registration: container.registration };
}
async function resume(seconds: number) {
  await vi.advanceTimersByTimeAsync(seconds * 1000);
  page.dispatchEvent(new Event("visibilitychange"));
  await settle();
}
const gone = () => Promise.reject(new TypeError("Failed to fetch dynamically imported module: https://app/assets/strategy-pdf-old.js"));
const NEEDS = "The PDF maker needs the new version of Perfect Draw. Press Update now at the top of the screen, then try again.";

beforeEach(() => {
  vi.resetModules(); vi.useFakeTimers(); reload.mockReset(); page.dialog = null;
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("window", new EventTarget()); vi.stubGlobal("document", page); vi.stubGlobal("navigator", { onLine: true });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe("app updates", () => {
  it("looks for an update at launch and when the app comes back, at most once a minute", async () => {
    const { registration } = await start();
    expect(registration.update).toHaveBeenCalledTimes(1);
    await resume(20);
    expect(registration.update).toHaveBeenCalledTimes(1);
    await resume(45);
    expect(registration.update).toHaveBeenCalledTimes(2);
  });

  it("offers a downloaded version and waits: only the player's tap reloads, once", async () => {
    const { updates, container, registration } = await start();
    registration.find();
    expect(updates.updateNeeded("The PDF maker")).toContain("which is downloading. Press Update now when it appears at the top of the screen");
    const next = registration.finish();
    expect(updates.updateNeeded("The PDF maker")).toBe(NEEDS);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(next.postMessage).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
    updates.applyUpdate(); updates.applyUpdate();
    expect(next.postMessage.mock.calls).toEqual([[{ type: "SKIP_WAITING" }]]);
    expect(reload).not.toHaveBeenCalled(); // not until the new version has taken over
    container.takeOver(next);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("offers a version that was already waiting when the app opened", async () => {
    const container = new FakeContainer();
    container.registration.waiting = new FakeWorker("installed");
    const { updates } = await start({ container });
    expect(updates.updateNeeded("The PDF maker")).toBe(NEEDS);
  });

  it("reloads anyway when the new version never reports taking over", async () => {
    const { updates, registration } = await start();
    registration.find(); registration.finish();
    updates.applyUpdate();
    await vi.advanceTimersByTimeAsync(9_000);
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("keeps running when another tab updates, and offers the update even offline", async () => {
    const { updates, container, registration } = await start();
    registration.find();
    container.takeOver(registration.finish());
    expect(reload).not.toHaveBeenCalled();
    vi.stubGlobal("navigator", { onLine: false }); // the new version's files are on the device
    expect(updates.updateNeeded("The PDF maker")).toBe(NEEDS);
    updates.applyUpdate();
    expect(reload).toHaveBeenCalledOnce();
  });

  it("says nothing on a first visit, when the first install takes over the page", async () => {
    const { updates, container, registration } = await start({ installed: false });
    registration.find();
    container.takeOver(registration.finish());
    expect(updates.updateNeeded("The PDF maker")).toBeNull();
    expect(reload).not.toHaveBeenCalled();
    registration.find(); registration.finish(); // the next deploy, with the same page still open
    expect(updates.updateNeeded("The PDF maker")).toBe(NEEDS);
  });

  // A hard reload (Shift+Reload) opens the page past the service worker: installed, but with no controller.
  it.each(["a deploy", "another tab's update"])("offers the update to a hard-reloaded page after %s", async how => {
    const container = new FakeContainer();
    container.registration.active = new FakeWorker("activated");
    const { updates, registration } = await start({ installed: false, container });
    if (how === "a deploy") {
      registration.find(); registration.finish();
      expect(updates.updateNeeded("The PDF maker")).toBe(NEEDS);
    } else container.takeOver(new FakeWorker("activated"));
    await expect(updates.loadPart("The PDF maker", gone)).rejects.toThrow(NEEDS);
    expect(reload).not.toHaveBeenCalled();
  });

  it("says nothing on a first visit whose install finished before the app looked", async () => {
    const container = new FakeContainer();
    const first = container.registration.active = new FakeWorker("activated");
    const { updates } = await start({ installed: false, container });
    container.takeOver(first);
    expect(updates.updateNeeded("The PDF maker")).toBeNull();
  });

  it("does nothing without service workers, and tries a failed registration again on return", async () => {
    const updates = await import("../src/updates");
    updates.startUpdates(undefined, reload); // navigator.serviceWorker is missing
    await updates.checkForUpdate();
    expect(updates.updateNeeded("The PDF maker")).toBeNull();
    vi.resetModules();
    const container = new FakeContainer();
    container.register.mockRejectedValueOnce(new Error("offline"));
    const { registration } = await start({ container });
    expect(registration.update).not.toHaveBeenCalled();
    await resume(1);
    expect(registration.update).toHaveBeenCalledOnce();
  });
});

describe("code that can't be loaded", () => {
  it("adds what the update costs, only when it's the update that's needed", async () => {
    const { updates, registration } = await start();
    await expect(updates.loadPart("The PDF maker", gone, "Extra note.")).rejects.toThrow(/try again\.$/);
    registration.find(); registration.finish();
    await expect(updates.loadPart("The PDF maker", gone, "Extra note.")).rejects.toThrow(`${NEEDS} Extra note.`);
  });

  it("knows Safari's words for a web page in the file's place, as a Wi-Fi sign-in sends", async () => {
    const { updates } = await start();
    const page = new TypeError("'text/html' is not a valid JavaScript MIME type.");
    await expect(updates.loadPart("The PDF maker", () => Promise.reject(page))).rejects.toThrow("The PDF maker couldn't be loaded. Check your connection and try again.");
  });

  it("doesn't blame the connection, or an update, for code that loaded and then failed", async () => {
    const { updates, registration } = await start();
    registration.find(); registration.finish();
    const broken = new ReferenceError("thing is not defined");
    await expect(updates.loadPart("The PDF maker", () => Promise.reject(broken))).rejects.toThrow("The PDF maker couldn't start. Close the app fully and open it again.");
    expect(console.error).toHaveBeenCalledWith("The PDF maker didn't load:", broken);
  });

  it("finds the update that removed it, and says what to press", async () => {
    const { updates, registration } = await start();
    registration.update.mockImplementation(async () => { registration.find(); registration.finish(); return undefined; });
    await expect(updates.loadPart("The PDF maker", gone)).rejects.toThrow(NEEDS);
    page.dialog = {};
    await expect(updates.loadPart("The PDF maker", gone)).rejects.toThrow("Close this window, then press Update now at the top of the screen");
    expect(reload).not.toHaveBeenCalled();
  });

  it("blames the connection when there's no update, or none that would help", async () => {
    const { updates, registration } = await start();
    const connection = "The PDF maker couldn't be loaded. Check your connection and try again.";
    await expect(updates.loadPart("The PDF maker", gone)).rejects.toThrow(connection);
    registration.find(); registration.finish();
    vi.stubGlobal("navigator", { onLine: false });
    await expect(updates.loadPart("The PDF maker", gone)).rejects.toThrow(connection);
    await expect(updates.loadPart("The PDF maker", async () => "loaded")).resolves.toBe("loaded");
  });

  it("answers within seconds when the check for an update hangs", async () => {
    const { updates, registration } = await start();
    registration.update.mockReturnValue(new Promise(() => {}));
    const failed = expect(updates.loadPart("The PDF maker", gone)).rejects.toThrow("Check your connection");
    await vi.advanceTimersByTimeAsync(5_000);
    await failed;
  });
});
