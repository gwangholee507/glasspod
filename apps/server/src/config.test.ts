import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";

describe("loadConfig action namespaces", () => {
  it("turns actions off when GLASSPOD_ACTION_NAMESPACES is missing or empty", () => {
    expect(loadConfig({}).actionNamespaces).toEqual([]);
    expect(
      loadConfig({ GLASSPOD_ACTION_NAMESPACES: " " }).actionNamespaces,
    ).toEqual([]);
  });

  it("reads watched namespaces once each", () => {
    expect(
      loadConfig({
        GLASSPOD_NAMESPACES: "shop,pay",
        GLASSPOD_ACTION_NAMESPACES: "pay, shop,pay",
      }).actionNamespaces,
    ).toEqual(["pay", "shop"]);
  });

  it("refuses a namespace that is not watched or not a name", () => {
    expect(() => loadConfig({ GLASSPOD_ACTION_NAMESPACES: "default" })).toThrow(
      /GLASSPOD_ACTION_NAMESPACES must be namespaces in/,
    );
    expect(() =>
      loadConfig({ GLASSPOD_ACTION_NAMESPACES: "glasspod-demo," }),
    ).toThrow(/GLASSPOD_ACTION_NAMESPACES must be a comma-separated list/);
  });
});

describe("loadConfig web dir", () => {
  it("serves no web files without GLASSPOD_WEB_DIR and reads the path", () => {
    expect(loadConfig({}).webDir).toBeUndefined();
    expect(loadConfig({ GLASSPOD_WEB_DIR: " " }).webDir).toBeUndefined();
    expect(loadConfig({ GLASSPOD_WEB_DIR: "../web/dist" }).webDir).toBe(
      "../web/dist",
    );
  });
});

describe("loadConfig rules file", () => {
  it("turns rules off without GLASSPOD_RULES_FILE and reads the path", () => {
    expect(loadConfig({}).rulesFile).toBeUndefined();
    expect(loadConfig({ GLASSPOD_RULES_FILE: " " }).rulesFile).toBeUndefined();
    expect(
      loadConfig({ GLASSPOD_RULES_FILE: "/etc/glasspod/rules/rules.yaml" })
        .rulesFile,
    ).toBe("/etc/glasspod/rules/rules.yaml");
  });
});

describe("loadConfig agent verify", () => {
  it("leaves the choice open without GLASSPOD_AGENT_VERIFY and reads the mode", () => {
    expect(loadConfig({}).agentVerify).toBeUndefined();
    expect(loadConfig({ GLASSPOD_AGENT_VERIFY: "off" }).agentVerify).toBe(
      "off",
    );
    expect(loadConfig({ GLASSPOD_AGENT_VERIFY: "pod-ip" }).agentVerify).toBe(
      "pod-ip",
    );
    expect(loadConfig({ GLASSPOD_AGENT_VERIFY: "token" }).agentVerify).toBe(
      "token",
    );
  });

  it("refuses another value", () => {
    expect(() => loadConfig({ GLASSPOD_AGENT_VERIFY: "on" })).toThrow(
      /GLASSPOD_AGENT_VERIFY must be one of: pod-ip, token, off/,
    );
  });

  it("reads the token audience, glasspod by default", () => {
    expect(loadConfig({}).tokenAudience).toBe("glasspod");
    expect(
      loadConfig({ GLASSPOD_TOKEN_AUDIENCE: " glasspod.example " })
        .tokenAudience,
    ).toBe("glasspod.example");
  });

  it("refuses a token audience with whitespace or too long", () => {
    for (const value of ["two words", "a".repeat(254)]) {
      expect(() => loadConfig({ GLASSPOD_TOKEN_AUDIENCE: value })).toThrow(
        /GLASSPOD_TOKEN_AUDIENCE must be 1 to 253 characters without whitespace/,
      );
    }
  });
});

describe("loadConfig store", () => {
  it("uses memory by default and does not read a database url", () => {
    expect(loadConfig({}).store).toBe("memory");
    expect(
      loadConfig({ GLASSPOD_DATABASE_URL: "postgres://a:b@db/x" }).databaseUrl,
    ).toBeUndefined();
  });

  it("takes a postgres url when the store is postgres", () => {
    for (const url of [
      "postgres://glasspod:pw@127.0.0.1:5432/glasspod",
      "postgresql://glasspod:pw@db/glasspod?sslmode=require",
    ]) {
      const config = loadConfig({
        GLASSPOD_STORE: "postgres",
        GLASSPOD_DATABASE_URL: url,
      });
      expect(config.databaseUrl).toBe(url);
    }
  });

  it("does not start without a url", () => {
    expect(() => loadConfig({ GLASSPOD_STORE: "postgres" })).toThrow(
      "GLASSPOD_DATABASE_URL is required",
    );
  });

  it("does not start with another kind of url, and does not repeat it", () => {
    for (const url of ["mysql://root:hunter2@db/x", "hunter2"]) {
      let message = "";
      try {
        loadConfig({
          GLASSPOD_STORE: "postgres",
          GLASSPOD_DATABASE_URL: url,
        });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toContain("must be a postgres://");
      expect(message).not.toContain("hunter2");
    }
  });

  it("does not start with an unknown store", () => {
    expect(() => loadConfig({ GLASSPOD_STORE: "mysql" })).toThrow(
      "GLASSPOD_STORE must be one of: memory, postgres",
    );
  });
});
