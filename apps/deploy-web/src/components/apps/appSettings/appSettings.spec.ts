import { describe, expect, it } from "bun:test";

import { COMPUTE_SIZES, DEFAULT_PORT, isValidPort, parseVariables } from "./appSettings";

describe("COMPUTE_SIZES", () => {
  it("offers small, medium and large sizes with the resources each one requests", () => {
    expect(COMPUTE_SIZES).toEqual([
      { id: "small", label: "Small", summary: "0.5 CPU, 512 MB memory", cpu: 0.5, memory: "512Mi", storage: "1Gi" },
      { id: "medium", label: "Medium", summary: "1 CPU, 1 GB memory", cpu: 1, memory: "1Gi", storage: "2Gi" },
      { id: "large", label: "Large", summary: "2 CPU, 4 GB memory", cpu: 2, memory: "4Gi", storage: "4Gi" }
    ]);
  });
});

describe("DEFAULT_PORT", () => {
  it("defaults to port 8080", () => {
    expect(DEFAULT_PORT).toBe(8080);
  });
});

describe(parseVariables.name, () => {
  it("reads one variable per line", () => {
    expect(parseVariables("NODE_ENV=production\nAPI_URL=https://api.example.com")).toEqual({
      env: { NODE_ENV: "production", API_URL: "https://api.example.com" },
      unreadableLines: []
    });
  });

  it("reads nothing from empty text", () => {
    expect(parseVariables("")).toEqual({ env: {}, unreadableLines: [] });
  });

  it("skips blank lines and comments", () => {
    expect(parseVariables("# database\n\n   \n  # cache\nREDIS_URL=redis://cache:6379\n")).toEqual({
      env: { REDIS_URL: "redis://cache:6379" },
      unreadableLines: []
    });
  });

  it("keeps a value that contains a hash sign", () => {
    expect(parseVariables("COLOR=#ff0000")).toEqual({ env: { COLOR: "#ff0000" }, unreadableLines: [] });
  });

  it("drops the export keyword in front of a variable", () => {
    expect(parseVariables("export NODE_ENV=production")).toEqual({ env: { NODE_ENV: "production" }, unreadableLines: [] });
  });

  it("trims the whitespace around the line, the name and the value", () => {
    expect(parseVariables("  NODE_ENV  =   production  \r\n\tPORT=3000\t")).toEqual({
      env: { NODE_ENV: "production", PORT: "3000" },
      unreadableLines: []
    });
  });

  it("keeps the equals signs inside a value", () => {
    expect(parseVariables("DATABASE_URL=postgres://db/app?sslmode=require&a=b")).toEqual({
      env: { DATABASE_URL: "postgres://db/app?sslmode=require&a=b" },
      unreadableLines: []
    });
  });

  it("reads an empty value", () => {
    expect(parseVariables("EMPTY=")).toEqual({ env: { EMPTY: "" }, unreadableLines: [] });
  });

  it("unwraps values in matching double or single quotes", () => {
    expect(parseVariables("GREETING=\"hello world\"\nNAME='console'")).toEqual({
      env: { GREETING: "hello world", NAME: "console" },
      unreadableLines: []
    });
  });

  it("keeps quotes that do not match", () => {
    expect(parseVariables('MIXED="hello\'\nOPEN="hello')).toEqual({
      env: { MIXED: "\"hello'", OPEN: '"hello' },
      unreadableLines: []
    });
  });

  it("keeps the last value of a variable set twice", () => {
    expect(parseVariables("PORT=3000\nPORT=4000")).toEqual({ env: { PORT: "4000" }, unreadableLines: [] });
  });

  it("reports the lines it cannot read, trimmed and in order, next to the ones it can", () => {
    expect(parseVariables("NODE_ENV=production\n  not a variable  \n1PORT=3000\n=value\nAPI-KEY=abc\nPORT=3000")).toEqual({
      env: { NODE_ENV: "production", PORT: "3000" },
      unreadableLines: ["not a variable", "1PORT=3000", "=value", "API-KEY=abc"]
    });
  });
});

describe(isValidPort.name, () => {
  it.each([1, 80, DEFAULT_PORT, 65535])("accepts port %i", port => {
    expect(isValidPort(port)).toBe(true);
  });

  it.each([0, -1, 65536, 8080.5, Number.NaN, Number("http"), Number.POSITIVE_INFINITY])("refuses port %s", port => {
    expect(isValidPort(port)).toBe(false);
  });
});
