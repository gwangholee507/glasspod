// 웹 화면 빌드 결과(apps/web/dist)를 제공합니다(docs/guides/T20.md). 화면과 API가 같은 출처가 됩니다(D4).
// GLASSPOD_WEB_DIR이 있을 때만 켭니다(결정 1). 파일, 화면 주소(새로 고침), 보안 헤더를 이 파일에서 모두 정합니다.
import { statSync } from "node:fs";
import path from "node:path";
import express from "express";
import type { Express, Request, RequestHandler, Response } from "express";
import type { ApiErrorBody } from "@glasspod/protocol";

// 해시가 이름에 들어 있는 빌드 결과가 있는 폴더입니다. Vite의 기본값(build.assetsDir)입니다.
const ASSETS_PREFIX = "/assets/";
// 화면 주소가 아닌 경로입니다. 이 경로는 파일이 없어도 index.html로 답하지 않습니다(결정 5).
const NOT_SCREENS = ["/api", "/health", "/agent"];

const IMMUTABLE = "public, max-age=31536000, immutable";
const REVALIDATE = "no-cache";

// 웹 파일 응답에만 붙이는 보안 헤더입니다(결정 3). 다른 사이트가 화면을 iframe으로 감싸지 못하게 합니다.
export const WEB_SECURITY_HEADERS = {
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
} as const;

export interface WebFiles {
  // 절대 경로입니다.
  dir: string;
}

// 웹 파일 폴더를 확인합니다. 폴더가 아니거나 index.html이 없으면 시작하지 않도록 예외를 던집니다(결정 1).
// 상대 경로는 서버 프로세스의 작업 폴더 기준입니다.
export function loadWebFiles(dir: string): WebFiles {
  const resolved = path.resolve(dir);
  const problem = (reason: string) =>
    new Error(
      `GLASSPOD_WEB_DIR ${reason} (got "${dir}", resolved ${resolved})`,
    );
  if (!isDirectory(resolved)) {
    throw problem("must be a directory");
  }
  if (!isFile(path.join(resolved, "index.html"))) {
    throw problem("must contain index.html (run npm run build:web)");
  }
  return { dir: resolved };
}

function isDirectory(target: string): boolean {
  try {
    return statSync(target).isDirectory();
  } catch {
    return false;
  }
}

function isFile(target: string): boolean {
  try {
    return statSync(target).isFile();
  } catch {
    return false;
  }
}

// /api, /health, /agent이거나 그 아래 경로인지입니다.
function isNotScreen(requestPath: string): boolean {
  return NOT_SCREENS.some(
    (prefix) => requestPath === prefix || requestPath.startsWith(`${prefix}/`),
  );
}

// 앱 맨 끝(/api의 404 뒤)에 붙입니다. 순서: 파일 → /assets/ 아래 없는 파일은 404 → 그 밖의 GET·HEAD는 index.html.
export function mountWeb(app: Express, web: WebFiles): void {
  const indexPath = path.join(web.dir, "index.html");

  const isHashedAsset = (filePath: string): boolean => {
    const relative = path.relative(web.dir, filePath).split(path.sep).join("/");
    return `/${relative}`.startsWith(ASSETS_PREFIX);
  };

  const files = express.static(web.dir, {
    // /는 아래 화면 주소 처리가 index.html로 답해 같은 헤더를 갖습니다.
    index: false,
    redirect: false,
    dotfiles: "ignore",
    setHeaders: (response, filePath) => {
      response.setHeader(
        "Cache-Control",
        isHashedAsset(filePath) ? IMMUTABLE : REVALIDATE,
      );
    },
  });

  const handler: RequestHandler = (request, response, next) => {
    if (
      (request.method !== "GET" && request.method !== "HEAD") ||
      isNotScreen(request.path)
    ) {
      next();
      return;
    }
    response.set(WEB_SECURITY_HEADERS);
    files(request, response, (error?: unknown) => {
      if (error !== undefined) {
        next(error);
        return;
      }
      // 파일이 없습니다. 배포 뒤 열려 있던 옛 탭이 없어진 /assets/*.js를 부르면 HTML이 아니라 404입니다(결정 5).
      if (request.path.startsWith(ASSETS_PREFIX)) {
        sendNotFound(request, response);
        return;
      }
      response.sendFile(
        indexPath,
        { headers: { "Cache-Control": REVALIDATE }, dotfiles: "allow" },
        (sendError) => {
          if (sendError !== undefined && !response.headersSent) {
            next(sendError);
          }
        },
      );
    });
  };
  app.use(handler);
}

function sendNotFound(request: Request, response: Response): void {
  const body: ApiErrorBody = {
    error: "not-found",
    detail: `no file ${request.path}`,
  };
  response.status(404).json(body);
}
