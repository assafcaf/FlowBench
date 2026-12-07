/**
 * Playwright, loaded the way tests/e2e loads it: installed globally (NODE_PATH) in CI and in dev
 * containers, never a dependency of the repository. Only the part of its API these tests use is
 * typed here, so the suite stays under the strict standard without importing Playwright's types.
 */
import { createRequire } from 'node:module';

export interface Locator {
  click(o?: { timeout?: number; button?: 'left' | 'right'; position?: { x: number; y: number } }): Promise<void>;
  dblclick(): Promise<void>;
  focus(): Promise<void>;
  boundingBox(): Promise<{ x: number; y: number; width: number; height: number } | null>;
  hover(): Promise<void>;
  evaluate<R, A>(fn: (el: Element, arg: A) => R, arg: A): Promise<R>;
  fill(value: string): Promise<void>;
  count(): Promise<number>;
  first(): Locator;
  last(): Locator;
  nth(i: number): Locator;
  locator(selector: string): Locator;
  filter(o: { hasText?: string | RegExp; has?: Locator }): Locator;
  innerText(): Promise<string>;
  textContent(): Promise<string | null>;
  getAttribute(name: string): Promise<string | null>;
  inputValue(): Promise<string>;
  isDisabled(): Promise<boolean>;
  isChecked(): Promise<boolean>;
  isVisible(): Promise<boolean>;
  waitFor(o?: { state?: 'attached' | 'detached' | 'visible' | 'hidden'; timeout?: number }): Promise<void>;
  setInputFiles(path: string): Promise<void>;
  press(key: string): Promise<void>;
  allInnerTexts(): Promise<string[]>;
  evaluateAll<R>(fn: (els: Element[]) => R): Promise<R>;
  getByText(text: string | RegExp): Locator;
}

export interface Page {
  goto(url: string): Promise<unknown>;
  url(): string;
  reload(): Promise<unknown>;
  route(url: string, handler: (route: { fulfill(o: { json: unknown }): Promise<void>; continue(): Promise<void> }) => Promise<void> | void): Promise<void>;
  waitForURL(url: RegExp | ((u: URL) => boolean), o?: { timeout?: number }): Promise<void>;
  locator(selector: string): Locator;
  waitForFunction<A>(fn: (arg: A) => boolean, arg: A, o?: { timeout?: number; polling?: number }): Promise<unknown>;
  screenshot(o: { path: string; fullPage?: boolean }): Promise<unknown>;
  on(event: 'pageerror', fn: (e: Error) => void): void;
  on(event: 'console', fn: (m: { type(): string; text(): string }) => void): void;
  on(event: 'response', fn: (r: { status(): number; url(): string; request(): { method(): string }; text(): Promise<string> }) => void): void;
  on(event: 'request' | 'requestfinished' | 'requestfailed', fn: (r: { url(): string; method(): string }) => void): void;
  keyboard: { press(key: string): Promise<void>; type(text: string): Promise<void> };
  mouse: {
    click(x: number, y: number, o?: { button?: 'left' | 'right' }): Promise<void>;
    move(x: number, y: number, o?: { steps?: number }): Promise<void>;
    down(): Promise<void>;
    up(): Promise<void>;
  };
  evaluate<R>(fn: () => R): Promise<R>;
  evaluate<R, A>(fn: (arg: A) => R, arg: A): Promise<R>;
  waitForResponse(pred: (r: { url(): string; status(): number; request(): { method(): string } }) => boolean, o?: { timeout?: number }): Promise<{ status(): number }>;
  /** HTTP in the page's own session (its cookies): only support/log.ts uses it, to read facts. */
  request: { get(url: string, o?: { headers?: Record<string, string> }): Promise<{ ok(): boolean; status(): number; text(): Promise<string>; json(): Promise<unknown> }> };
  close(): Promise<void>;
}

export interface Context {
  newPage(): Promise<Page>;
  on(event: 'request', fn: (r: { url(): string; method(): string }) => void): void;
  addInitScript(script: string): Promise<void>;
  close(): Promise<void>;
}

export interface Browser {
  newContext(o: { viewport: { width: number; height: number }; colorScheme?: 'light' | 'dark'; deviceScaleFactor?: number }): Promise<Context>;
  close(): Promise<void>;
}

interface Playwright {
  chromium: { launch(o?: { headless?: boolean }): Promise<Browser> };
}

function isPlaywright(v: unknown): v is Playwright {
  if (typeof v !== 'object' || v === null || !('chromium' in v)) return false;
  const c: unknown = v.chromium;
  return typeof c === 'object' && c !== null && 'launch' in c && typeof c.launch === 'function';
}

/** Playwright, or why it cannot be used (the suite then skips and says so). */
export function loadPlaywright(): { ok: true; pw: Playwright } | { ok: false; why: string } {
  let v: unknown;
  try {
    v = createRequire(import.meta.url)('playwright');
  } catch {
    return { ok: false, why: 'playwright is not installed globally (npm i -g playwright && npx playwright install chromium; NODE_PATH=$(npm root -g))' };
  }
  return isPlaywright(v) ? { ok: true, pw: v } : { ok: false, why: 'the module named playwright has no chromium.launch' };
}
