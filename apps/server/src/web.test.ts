import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import type { IncomingHttpHeaders, Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WEB_SECURITY_HEADERS, loadWebFiles, mountWeb } from "./web.js";

const INDEX_HTML = "<!doctype html><title>Glasspod</title>";
const SECRET = "do not serve this";

let root: string;
let dist: string;
let server: Server;
let base: string;

// 앱 맨 끝에 웹을 붙인 가짜 서버입니다. /api와 /health는 createApp처럼 먼저 답합니다.
beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "glasspod-web-"));
  dist = path.join(root, "dist");
  await mkdir(path.join(dist, "assets"), { recursive: true });
  await writeFile(path.join(dist, "index.html"), INDEX_HTML);
  await writeFile(path.join(dist, "logo.svg"), "<svg/>");
  await writeFile(path.join(dist, "assets", "index-abc123.js"), "export {};");
  await writeFile(path.join(dist, "assets", "font-abc123.woff2"), "font");
  // dist 밖의 파일입니다. 어떤 주소로도 나오면 안 됩니다.
  await writeFile(path.join(root, "secret.txt"), SECRET);

  const app = express();
  app.get("/health", (_request, response) => {
    response.json({ status: "ok" });
  });
  app.use("/api", (_request, response) => {
    response.status(404).json({ error: "not-found", detail: "no API route" });
  });
  mountWeb(app, loadWebFiles(dist));

  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(root, { recursive: true, force: true });
});

// fetch는 %2e%2e를 ..로 합쳐 버리므로, 주소를 그대로 보내야 하는 확인에 씁니다.
// fetch(undici)는 조건부 요청에 Cache-Control: no-cache를 덧붙여 304를 막으므로 그 확인에도 씁니다.
function rawGet(
  rawPath: string,
  headers: Record<string, string> = {},
): Promise<{
  status: number;
  body: string;
  headers: IncomingHttpHeaders;
}> {
  return new Promise((resolve, reject) => {
    const { port } = server.address() as AddressInfo;
    const pending = request(
      { host: "127.0.0.1", port, path: rawPath, method: "GET", headers },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => (body += chunk));
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            body,
            headers: response.headers,
          }),
        );
      },
    );
    pending.on("error", reject);
    pending.end();
  });
}

function expectSecurityHeaders(response: Response): void {
  for (const [name, value] of Object.entries(WEB_SECURITY_HEADERS)) {
    expect(response.headers.get(name)).toBe(value);
  }
}

describe("web files", () => {
  it("serves index.html at / and /index.html and asks to revalidate", async () => {
    for (const url of ["/", "/index.html"]) {
      const response = await fetch(`${base}${url}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/html");
      expect(response.headers.get("cache-control")).toBe("no-cache");
      expectSecurityHeaders(response);
      expect(await response.text()).toBe(INDEX_HTML);
    }
  });

  it("caches the hashed files under /assets/ for a year", async () => {
    const script = await fetch(`${base}/assets/index-abc123.js`);
    expect(script.status).toBe(200);
    expect(script.headers.get("content-type")).toContain("javascript");
    expect(script.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable",
    );
    expectSecurityHeaders(script);
    const font = await fetch(`${base}/assets/font-abc123.woff2`);
    expect(font.headers.get("content-type")).toBe("font/woff2");
    expect(font.headers.get("cache-control")).toContain("immutable");
  });

  it("revalidates the other files and answers 304 for an unchanged one", async () => {
    const first = await fetch(`${base}/logo.svg`);
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toContain("image/svg+xml");
    expect(first.headers.get("cache-control")).toBe("no-cache");
    const etag = first.headers.get("etag");
    expect(etag).not.toBeNull();
    const second = await rawGet("/logo.svg", { "If-None-Match": etag ?? "" });
    expect(second.status).toBe(304);
    expect(second.headers["cache-control"]).toBe("no-cache");
  });

  it("answers a screen address with index.html so a reload works", async () => {
    // 이름에 .가 있는 Pod도 파일로 보지 않습니다.
    for (const url of [
      "/pods/glasspod-demo/orders-7d9f8.x2kq1",
      "/rules",
      "/isolated",
      "/actions?namespace=glasspod-demo",
      "/no/such/screen",
    ]) {
      const response = await fetch(`${base}${url}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-cache");
      expectSecurityHeaders(response);
      expect(await response.text()).toBe(INDEX_HTML);
    }
  });

  it("answers HEAD like GET without a body", async () => {
    const response = await fetch(`${base}/pods/a/b`, { method: "HEAD" });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(await response.text()).toBe("");
  });

  it("answers 404 JSON for a missing file under /assets/, not index.html", async () => {
    const response = await fetch(`${base}/assets/index-old999.js`);
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({
      error: "not-found",
      detail: "no file /assets/index-old999.js",
    });
  });

  it("leaves /api, /health and /agent alone", async () => {
    const api = await fetch(`${base}/api/nope`);
    expect(api.status).toBe(404);
    expect(await api.json()).toMatchObject({ error: "not-found" });
    expect(api.headers.get("x-frame-options")).toBeNull();

    const health = await fetch(`${base}/health`);
    expect(await health.json()).toEqual({ status: "ok" });

    // /agent는 WebSocket 주소입니다. 일반 요청에 화면을 돌려주지 않습니다.
    for (const url of ["/agent", "/agent/x"]) {
      const agent = await fetch(`${base}${url}`);
      expect(agent.status).toBe(404);
      expect(await agent.text()).not.toContain("Glasspod");
    }
  });

  it("does not answer other methods with the screen", async () => {
    const response = await fetch(`${base}/`, { method: "POST", body: "{}" });
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain("Glasspod");
  });

  it("never serves a file outside the folder", async () => {
    for (const rawPath of [
      "/assets/%2e%2e/secret.txt",
      "/assets/%2e%2e/%2e%2e/secret.txt",
      "/%2e%2e/secret.txt",
      "/assets/..%2fsecret.txt",
      "/secret.txt",
    ]) {
      const reply = await rawGet(rawPath);
      expect(reply.body, rawPath).not.toContain(SECRET);
    }
    // 폴더 밖으로 나가려는 /assets/ 주소는 화면이 아니라 404입니다.
    expect((await rawGet("/assets/%2e%2e/secret.txt")).status).toBe(404);
  });
});

describe("loadWebFiles", () => {
  it("returns the absolute folder", async () => {
    expect(loadWebFiles(dist)).toEqual({ dir: dist });
    // 상대 경로는 작업 폴더 기준입니다.
    expect(loadWebFiles(path.relative(process.cwd(), dist)).dir).toBe(dist);
  });

  it("refuses a missing folder, a file and a folder without index.html", async () => {
    expect(() => loadWebFiles(path.join(root, "missing"))).toThrow(
      /GLASSPOD_WEB_DIR must be a directory/,
    );
    expect(() => loadWebFiles(path.join(dist, "index.html"))).toThrow(
      /must be a directory/,
    );
    expect(() => loadWebFiles(path.join(dist, "assets"))).toThrow(
      /must contain index.html/,
    );
  });
});
