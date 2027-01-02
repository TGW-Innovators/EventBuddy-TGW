import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

const FRONTEND_ROOT = fileURLToPath(new URL("..", import.meta.url));

let server;
let Navbar;
let AuthContext;

before(async () => {
  server = await createServer({
    root: FRONTEND_ROOT,
    configFile: false,
    logLevel: "silent",
    appType: "custom",
    server: { middlewareMode: true, hmr: false, watch: null },
  });
  ({ default: Navbar } = await server.ssrLoadModule("/src/components/layout/Navbar.jsx"));
  ({ AuthContext } = await server.ssrLoadModule("/src/context/AuthContext.jsx"));
});

after(async () => {
  await server?.close();
});

const renderNavbar = () =>
  renderToStaticMarkup(
    React.createElement(
      AuthContext.Provider,
      { value: { isAuthenticated: false, user: null, loading: false } },
      React.createElement(
        MemoryRouter,
        { initialEntries: ["/"] },
        React.createElement(Navbar)
      )
    )
  );

describe("Navbar navigation labels", () => {
  test("desktop navigation renders 'Events' and not 'Teams'", () => {
    const html = renderNavbar();
    const navMatch = html.match(/<nav[^>]*>([\s\S]*?)<\/nav>/);
    assert.ok(navMatch, "desktop <nav> should render");

    const navHtml = navMatch[1];
    assert.match(navHtml, />Events</);
    assert.doesNotMatch(navHtml, />Teams</);
  });
});
