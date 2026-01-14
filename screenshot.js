#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");

function parseArgs(argv) {
  const args = {};
  const flags = new Set([
    "--full-page",
    "--omit-background",
    "--headless",
    "--no-headless",
  ]);

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    if (flags.has(a)) {
      args[a] = true;
      continue;
    }
    const val = argv[i + 1];
    if (val && !val.startsWith("--")) {
      args[a] = val;
      i++;
    } else {
      args[a] = true;
    }
  }
  return args;
}

function parseJsonEnv(name) {
  const raw = process.env[name];
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (e) {
    throw new Error(`${name} is not valid JSON`);
  }
}

function parseKeyValueList(str) {
  if (!str) return null;
  return str.split(";").map((pair) => {
    const idx = pair.indexOf("=");
    if (idx === -1) return null;
    const key = pair.slice(0, idx).trim();
    const value = pair.slice(idx + 1).trim();
    if (!key) return null;
    return { key, value };
  }).filter(Boolean);
}

function parseClip(str) {
  if (!str) return null;
  const [x, y, width, height] = str.split(",").map((v) => Number(v));
  if ([x, y, width, height].some((v) => Number.isNaN(v))) return null;
  return { x, y, width, height };
}

function parseViewport(str) {
  if (!str) return null;
  const [width, height] = str.split(",").map((v) => Number(v));
  if ([width, height].some((v) => Number.isNaN(v))) return null;
  return { width, height };
}

function usage(exitCode = 0) {
  const text = `
Usage:
  ./screenshot.js --url <URL> [--path <FILE>] [options]

Options:
  --url <URL>                  Target URL (required)
  --path <FILE>                Output path (default: ./out/<time>_<hostname>.<ext>)
  --type <png|jpeg|webp>        Screenshot type (default: png)
  --quality <0-100>             JPEG/WEBP quality
  --full-page                  Capture full page
  --clip x,y,w,h               Clip rect
  --viewport w,h               Viewport size (default: 1280,720)
  --device-scale <number>       deviceScaleFactor
  --omit-background             Transparent background (png)
  --wait-until <event>          load | domcontentloaded | networkidle0 | networkidle2
  --timeout <ms>                Navigation timeout (default: 30000)
  --delay <ms>                  Wait extra ms before screenshot
  --wait-selector <css>         Wait for selector before screenshot
  --user-agent <string>         Set user agent
  --http-auth <user:pass>       HTTP basic auth
  --headers-json <json>         Extra headers JSON
  --cookies-json <json>         Cookies JSON array
  --headless                    Force headless (default)
  --no-headless                 Disable headless (opens browser)

Environment:
  PUPPETEER_HEADERS             JSON object for extra headers
  PUPPETEER_COOKIES             JSON array of cookies
  PUPPETEER_COOKIE_STRING       Cookie string "a=b; c=d" (appends)

Examples:
  PUPPETEER_HEADERS='{"X-Test":"1"}' \\
  PUPPETEER_COOKIES='[{"name":"sid","value":"abc","domain":"example.com"}]' \\
  ./screenshot.js --url https://example.com --path out.png --full-page
`;
  console.log(text.trim());
  process.exit(exitCode);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args["--help"] || args["-h"]) usage(0);

  const url = args["--url"];
  const outPathArg = args["--path"];
  if (!url) usage(1);

  const puppeteer = require("puppeteer");

  const viewport = parseViewport(args["--viewport"]) || { width: 1280, height: 720 };
  const deviceScaleFactor = args["--device-scale"] ? Number(args["--device-scale"]) : undefined;

  const headless = args["--no-headless"] ? false : true;

  const browser = await puppeteer.launch({
    headless,
    defaultViewport: {
      ...viewport,
      ...(deviceScaleFactor ? { deviceScaleFactor } : {}),
    },
  });

  try {
    const page = await browser.newPage();

    if (args["--user-agent"]) {
      await page.setUserAgent(args["--user-agent"]);
    }

    if (args["--http-auth"]) {
      const [username, password] = String(args["--http-auth"]).split(":");
      if (!username || password === undefined) {
        throw new Error("--http-auth must be in user:pass format");
      }
      await page.authenticate({ username, password });
    }

    const headersFromEnv = parseJsonEnv("PUPPETEER_HEADERS");
    const headersFromArgs = args["--headers-json"]
      ? JSON.parse(args["--headers-json"])
      : null;
    const extraHeaders = Object.assign({}, headersFromEnv || {}, headersFromArgs || {});
    if (Object.keys(extraHeaders).length > 0) {
      await page.setExtraHTTPHeaders(extraHeaders);
    }

    const cookiesFromEnv = parseJsonEnv("PUPPETEER_COOKIES") || [];
    const cookiesFromArgs = args["--cookies-json"]
      ? JSON.parse(args["--cookies-json"])
      : [];
    const cookieString = process.env.PUPPETEER_COOKIE_STRING;
    const cookiePairs = parseKeyValueList(cookieString) || [];

    const cookies = [...cookiesFromEnv, ...cookiesFromArgs];
    if (cookiePairs.length > 0) {
      for (const { key, value } of cookiePairs) {
        cookies.push({ name: key, value });
      }
    }

    if (cookies.length > 0) {
      await page.goto(url, { waitUntil: "domcontentloaded" });
      const normalized = cookies.map((c) => {
        if (c.url || c.domain) return c;
        return { ...c, url };
      });
      await page.setCookie(...normalized);
    }

    const waitUntil = args["--wait-until"] || "networkidle2";
    const timeout = args["--timeout"] ? Number(args["--timeout"]) : 30000;
    await page.goto(url, { waitUntil, timeout });

    if (args["--wait-selector"]) {
      await page.waitForSelector(args["--wait-selector"], { timeout });
    }

    if (args["--delay"]) {
      const delay = Number(args["--delay"]);
      if (!Number.isNaN(delay) && delay > 0) {
        await new Promise((r) => setTimeout(r, delay));
      }
    }

  const type = args["--type"] || "png";
    const qualityRaw = args["--quality"] ? Number(args["--quality"]) : undefined;
    const clip = parseClip(args["--clip"]);
    const fullPage = Boolean(args["--full-page"]);

    if (clip && fullPage) {
      throw new Error("--clip and --full-page cannot be used together");
    }

    const outputPath = (() => {
      if (outPathArg) return path.resolve(outPathArg);
      const u = new URL(url);
      const host = u.hostname || "unknown";
      const now = new Date();
      const stamp = [
        now.getFullYear(),
        String(now.getMonth() + 1).padStart(2, "0"),
        String(now.getDate()).padStart(2, "0"),
      ].join("") + "_" + [
        String(now.getHours()).padStart(2, "0"),
        String(now.getMinutes()).padStart(2, "0"),
        String(now.getSeconds()).padStart(2, "0"),
      ].join("");
      const outDir = path.resolve(process.cwd(), "out");
      fs.mkdirSync(outDir, { recursive: true });
      return path.join(outDir, `${stamp}_${host}.${type}`);
    })();

    const screenshotOptions = {
      path: outputPath,
      type,
      fullPage,
      omitBackground: Boolean(args["--omit-background"]),
      ...(clip ? { clip } : {}),
      ...((type === "jpeg" || type === "webp") && qualityRaw !== undefined
        ? { quality: qualityRaw }
        : {}),
    };

    await page.screenshot(screenshotOptions);
    console.log(`Saved: ${screenshotOptions.path}`);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
