/**
 * ADR-0050: the browser holds one live stream, shared by its tabs and split by topic. Twenty tabs
 * of one browser profile, each on a different run that needs the person, all follow their runs
 * live, and a Retry pressed in one of them is still answered within its budget: before, each tab
 * held a stream per run plus one for launch progress, so three tabs used up the six connections a
 * browser allows per host and every other request waited (runs bug (c)). A SharedWorker that
 * exists but fails (not found, throws, silent) leaves the tab on the next way, still live (P6-2).
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { App, RunPage } from "./support/app.js";
import { RunPage as Run } from "./support/app.js";
import {
  skipReason,
  unexpected,
  useSuite,
  WORKFLOWS,
} from "./support/suite.js";

/** Tabs open at once, each on its own run. */
const TABS = 20;
/** How long a Retry may take to be answered with every tab open (an answer from the engine on this machine takes well under a second). */
const RETRY_BUDGET_MS = 5_000;

const skip = skipReason({ real: false });
const s = useSuite("tabs", {
  repos: { notes: { "README.md": "# Notes\n" } },
  // every writer's turn fails, so each run halts on its first step and offers Retry
  mock: {
    rules: [
      {
        match: "Write a two-sentence note",
        turns: [{ error: "The model is unavailable." }],
      },
    ],
  },
});

describe.skipIf(skip !== undefined)(
  "one live stream for every tab (ADR-0050)",
  () => {
    it(`${String(TABS)} tabs on ${String(TABS)} runs: every tab follows its run live, and Retry answers within budget`, async () => {
      const ui = await s.person();
      const streams: string[] = [];
      ui.onRequest((url, method) => {
        if (
          method === "GET" &&
          (/\/v1\/live$/.test(url) || /\/stream(\?|$)/.test(url))
        )
          streams.push(url.replace(/^https?:\/\/[^/]+/, ""));
      });
      const project = await ui.importWorkflow(join(WORKFLOWS, "mini.json"));
      const runs: string[] = [];
      for (let i = 0; i < TABS; i++) {
        await ui.openWorkflow(project, "main");
        const run = await ui.startRun({
          repo: s.repos["notes"] ?? "",
          inputs: [`Note ${String(i + 1)}`],
        });
        runs.push(run.id);
      }
      const tabs: Array<{ app: App; run: RunPage }> = [];
      for (const id of runs) {
        const app = await ui.tab();
        const run = new Run(app, project, id, s.repos["notes"] ?? "");
        await run.open();
        tabs.push({ app, run });
      }
      // every tab shows its own run halted, read live
      for (const t of tabs) await t.run.waitForStep("main.write", "needs-you");
      await ui.shot("twenty-tabs");

      const last = tabs[tabs.length - 1];
      if (last === undefined) throw new Error("no tab");
      const card = await last.run.card("main.write");
      const halt = await card.getAttribute("id");
      const asked = Date.now();
      const answered = last.app.page.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          /\/v1\/runs\/[^/]+\/commands$/.test(r.url()),
        { timeout: RETRY_BUDGET_MS },
      );
      await card.locator(".x-ans").filter({ hasText: "Retry" }).first().click();
      expect((await answered).status()).toBe(200);
      expect(Date.now() - asked).toBeLessThan(RETRY_BUDGET_MS);
      // the retried turn fails again, and that tab hears it live: a new halt, with nothing reloaded
      await expect
        .poll(
          () => s.mock.records().filter((r) => r.kind === "prompt").length,
          { timeout: 30_000 },
        )
        .toBeGreaterThan(TABS);
      await expect
        .poll(
          async () => (await last.run.card("main.write")).getAttribute("id"),
          { timeout: 30_000 },
        )
        .not.toBe(halt);

      // one stream for the whole browser: no tab opened one of its own
      // no tab opened a stream of its own: every tab heard its run through the browser's one stream (its SharedWorker)
      expect(streams).toEqual([]);
      // and that stream is the SharedWorker's: the built app starts its worker (Settings names the way)
      await last.app.page.evaluate(() => {
        location.hash = "#/settings";
      });
      await expect
        .poll(
          () =>
            last.app.page
              .locator("[data-live-path]")
              .getAttribute("data-live-path"),
          { timeout: 10_000 },
        )
        .toBe("shared");
      for (const t of tabs) expect(unexpected(t.app.errors)).toEqual([]);
      expect(unexpected(ui.errors)).toEqual([]);
      shared.project = project;
      shared.runs = runs;
    });

    it("without a SharedWorker the tabs elect one leader that holds the stream; when it closes, another takes over", async () => {
      const { project, runs } = shared;
      if (runs.length < 3)
        throw new Error("the first scenario started no runs");
      const ui = await s.person(
        undefined,
        "Object.defineProperty(globalThis, 'SharedWorker', { value: undefined, configurable: true, writable: true });",
      );
      const tabs: Array<{ app: App; run: RunPage; streams: number }> = [];
      for (const [i, id] of runs.slice(0, 3).entries()) {
        // the person's first tab is one of the three
        const app = i === 0 ? ui : await ui.tab();
        const t = {
          app,
          run: new Run(app, project, id, s.repos["notes"] ?? ""),
          get streams(): number {
            return app.requests.filter((r) => /^GET .*\/v1\/live$/.test(r))
              .length;
          },
        };
        await t.run.open();
        tabs.push(t);
      }
      for (const t of tabs) await t.run.waitForStep("main.write", "needs-you");
      // one tab holds the stream for all three
      expect(tabs.map((t) => t.streams).reduce((a, b) => a + b, 0)).toBe(1);
      const leader = tabs.find((t) => t.streams === 1);
      if (leader === undefined) throw new Error("no tab holds the stream");
      await leader.app.page.close();
      const rest = tabs.filter((t) => t !== leader);
      // another tab takes the lock and opens the stream; the others ask it for their runs again
      await expect
        .poll(() => rest.reduce((a, t) => a + t.streams, 0), {
          timeout: 30_000,
        })
        .toBe(1);
      const other = rest[0];
      if (other === undefined) throw new Error("no tab left");
      const card = await other.run.card("main.write");
      const halt = await card.getAttribute("id");
      await card.locator(".x-ans").filter({ hasText: "Retry" }).first().click();
      await expect
        .poll(
          async () => (await other.run.card("main.write")).getAttribute("id"),
          { timeout: 30_000 },
        )
        .not.toBe(halt);
      for (const t of rest) expect(unexpected(t.app.errors)).toEqual([]);
    });
    // P6-2: in a browser whose SharedWorker exists but does not work, the page must not go silent
    // A worker whose script throws fires `error`: that case waits far past any runner's jitter for
    // the hello (`FLOWBENCH_LIVE_HELLO_MS`), so only that event can move the tab on. A worker that is
    // silent is left by the 2 s deadline itself. A script that is not found takes either way (the
    // unit tests pin its error path).
    const LONG = 60_000;
    const BROKEN: ReadonlyArray<{
      how: string;
      url: string;
      hello?: number;
      skipped: RegExp;
    }> = [
      // Chromium sometimes fires no error for a script it could not load (see the reload test below): the deadline covers it
      {
        how: "its script is not found",
        url: "'/__flowbench-no-such-worker.js'",
        skipped: /shared worker (failed to load|did not answer within 2 s)/,
      },
      {
        how: "its script throws on start",
        url: "URL.createObjectURL(new Blob(['throw new Error(\"broken on start\")'], { type: 'text/javascript' }))",
        hello: LONG,
        skipped: /shared worker failed/,
      },
      {
        how: "it never answers",
        url: "URL.createObjectURL(new Blob(['onconnect = () => {}'], { type: 'text/javascript' }))",
        skipped: /shared worker did not answer within 2 s/,
      },
    ];
    for (const [k, b] of BROKEN.entries()) {
      it(`a SharedWorker that exists but fails (${b.how}): the tab takes the next way and keeps updating live, and Settings says which`, async () => {
        const { project, runs } = shared;
        const id = runs[3 + k];
        if (id === undefined)
          throw new Error("the first scenario started too few runs");
        const hello =
          b.hello !== undefined
            ? `globalThis.FLOWBENCH_LIVE_HELLO_MS = ${String(b.hello)};`
            : "";
        const ui = await s.person(
          undefined,
          `(() => { ${hello} const Real = globalThis.SharedWorker; const url = ${b.url}; globalThis.SharedWorker = class extends Real { constructor(_u, o) { super(url, o); } }; })();`,
        );
        const logged: string[] = [];
        ui.page.on("console", (m) => {
          if (m.text().startsWith("[flowbench live]")) logged.push(m.text());
        });
        const run = new Run(ui, project, id, s.repos["notes"] ?? "");
        await run.open();
        await run.waitForStep("main.write", "needs-you");
        // the tab holds the stream itself, as the leader of its browser
        try {
          await expect
            .poll(
              () =>
                ui.requests.filter((r) => /^GET .*\/v1\/live$/.test(r)).length,
              { timeout: 10_000 },
            )
            .toBe(1);
        } catch (e) {
          throw new Error(
            `The tab opened no stream of its own. It said: ${logged.join(" | ") || "nothing"}`,
            { cause: e },
          );
        }
        const card = await run.card("main.write");
        const halt = await card.getAttribute("id");
        await card
          .locator(".x-ans")
          .filter({ hasText: "Retry" })
          .first()
          .click();
        await expect
          .poll(async () => (await run.card("main.write")).getAttribute("id"), {
            timeout: 30_000,
          })
          .not.toBe(halt);
        // Settings names the way, and why the shared one was left
        await ui.page.evaluate(() => {
          location.hash = "#/settings";
        });
        const said = ui.page.locator("[data-live-path]");
        await expect
          .poll(() => said.getAttribute("data-live-path"), { timeout: 10_000 })
          .toBe("leader");
        expect(await ui.page.locator(".x-live").innerText()).toMatch(b.skipped);
        expect(unexpected(ui.errors)).toEqual([]);
      });
    }

    // The not-found case again and again in one browser profile, on the deadline the app ships with.
    // Chromium does not always report a worker script it could not load: in about 2 of 100 reloads it
    // asks for the script and then fires no `error` at all (seen with a listener attached inside the
    // constructor, and with a fresh script address per load). The hello deadline is what covers that,
    // so every load must reach the leader way within the deadline plus margin, by either reason.
    const LOADS = 50;
    it(`a SharedWorker whose script is not found, ${String(LOADS)} reloads in one browser profile: every load holds the stream as the leader within seconds`, async () => {
      const { project, runs } = shared;
      const id = runs[6];
      if (id === undefined)
        throw new Error("the first scenario started too few runs");
      const ui = await s.person(
        undefined,
        "(() => { const Real = globalThis.SharedWorker; globalThis.SharedWorker = class extends Real { constructor(_u, o) { super('/__flowbench-no-such-worker.js', o); } }; })();",
      );
      let logged: string[] = [];
      ui.page.on("console", (m) => {
        if (m.text().startsWith("[flowbench live]")) logged.push(m.text());
      });
      const streams = (): number =>
        ui.requests.filter((r) => /^GET .*\/v1\/live$/.test(r)).length;
      await new Run(ui, project, id, s.repos["notes"] ?? "").open();
      const missed: string[] = [];
      const ways = { error: 0, deadline: 0 };
      for (let i = 0; i < LOADS; i++) {
        const before = streams();
        logged = [];
        await ui.page.reload();
        try {
          await expect
            .poll(
              () =>
                streams() > before &&
                logged.some((l) => l.startsWith("[flowbench live] leader")),
              { timeout: 10_000, interval: 50 },
            )
            .toBe(true);
          if (logged.some((l) => /shared worker failed to load/.test(l)))
            ways.error += 1;
          else ways.deadline += 1;
        } catch {
          missed.push(
            `load ${String(i + 1)}: ${String(streams() - before)} streams; it said: ${logged.join(" | ") || "nothing"}`,
          );
        }
      }
      console.info(
        `not-found reloads: ${String(ways.error)} left by the worker's error, ${String(ways.deadline)} by the deadline`,
      );
      expect(missed).toEqual([]);
      expect(ways.error).toBeGreaterThan(0);
      expect(unexpected(ui.errors)).toEqual([]);
    });
  },
);

/** What the first scenario leaves for the second: its project and runs. */
const shared: { project: string; runs: string[] } = { project: "", runs: [] };
