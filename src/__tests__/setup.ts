import { createRequire } from 'node:module';
import { afterEach, expect, mock } from 'bun:test';
import * as matchers from '@testing-library/jest-dom/matchers';

type JsdomWindow = Window & typeof globalThis;
type JsdomModule = {
  JSDOM: new (html?: string, options?: { url?: string }) => { window: JsdomWindow };
};

const loadFromNode = createRequire(import.meta.url);
const { JSDOM } = loadFromNode('jsdom') as JsdomModule;

const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
  url: 'http://localhost:3000/',
});

const FORCE_DOM_GLOBALS = new Set<string>([
  'window',
  'document',
  'navigator',
  'location',
  'history',
  'localStorage',
  'sessionStorage',
  'getComputedStyle',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'Event',
  'CustomEvent',
  'UIEvent',
  'MouseEvent',
  'KeyboardEvent',
  'FocusEvent',
  'InputEvent',
  'MutationObserver',
]);

const domWindowRecord = dom.window as unknown as Record<string, unknown>;
const globalRecord = globalThis as unknown as Record<string, unknown>;

for (const key of Object.getOwnPropertyNames(dom.window)) {
  if (FORCE_DOM_GLOBALS.has(key) || key in globalRecord || key.startsWith('_')) {
    continue;
  }
  const descriptor = Object.getOwnPropertyDescriptor(dom.window, key);
  if (descriptor) {
    Object.defineProperty(globalThis, key, {
      ...descriptor,
      configurable: true,
    });
  }
}

for (const key of FORCE_DOM_GLOBALS) {
  if (!(key in domWindowRecord)) {
    continue;
  }
  const existing = Object.getOwnPropertyDescriptor(globalThis, key);
  if (!existing || existing.configurable) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value: domWindowRecord[key],
    });
  } else if (existing.writable) {
    globalRecord[key] = domWindowRecord[key];
  }
}

globalRecord.IS_REACT_ACT_ENVIRONMENT = true;

const IntersectionObserverMock = mock(() => ({
  observe: mock(),
  unobserve: mock(),
  disconnect: mock(),
}));

Object.defineProperty(dom.window, 'IntersectionObserver', {
  writable: true,
  configurable: true,
  value: IntersectionObserverMock,
});

Object.defineProperty(globalThis, 'IntersectionObserver', {
  writable: true,
  configurable: true,
  value: IntersectionObserverMock,
});

const { cleanup } = await import('@testing-library/react');

expect.extend(matchers);
mock.module('server-only', () => ({}));

afterEach(() => {
  cleanup();
});
