import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test, type TestContext } from "node:test";

import {
  createImportThreatFeed,
  DEFAULT_FEED_URL,
  safeHref,
  sortAdvisories,
  summarizeAdvisories,
  validateFeedUrl,
} from "../src/modules/vulnerabilities/application/import-threat-feed";
import type { FeedAdvisory } from "../src/modules/vulnerabilities/domain/vulnerability";
import {
  ApiError,
  HttpVulnerabilityRepository,
} from "../src/modules/vulnerabilities/infrastructure/http-vulnerability.repository";
import { MockVulnerabilityRepository } from "../src/modules/vulnerabilities/infrastructure/mock-vulnerability.repository";

async function startFeedServer(
  t: TestContext,
  status: number,
  responseBody: unknown,
) {
  const calls: {
    url: string | undefined;
    method: string | undefined;
    contentType: string | undefined;
    body: string;
  }[] = [];

  const server = createServer(async (request, response) => {
    request.setEncoding("utf8");
    let body = "";

    for await (const chunk of request) {
      body += chunk;
    }

    calls.push({
      url: request.url,
      method: request.method,
      contentType: request.headers["content-type"],
      body,
    });

    response.writeHead(status, { "Content-Type": "application/json" });
    response.end(JSON.stringify(responseBody));
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  t.after(
    () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
        server.closeAllConnections();
      }),
  );

  const address = server.address();
  assert.ok(address && typeof address === "object");

  return { baseUrl: `http://127.0.0.1:${address.port}`, calls };
}

function advisory(overrides: Partial<FeedAdvisory>): FeedAdvisory {
  return {
    id: "a",
    cveId: null,
    title: "Aviso",
    link: null,
    category: null,
    publishedAt: null,
    description: null,
    cvssScore: null,
    severity: null,
    knownExploited: false,
    suspicious: false,
    suspiciousReasons: [],
    feedTitle: null,
    feedUrl: DEFAULT_FEED_URL,
    lastSeenAt: "2026-11-18T00:00:00Z",
    ...overrides,
  };
}

test("solo se aceptan URLs http(s) sin credenciales", () => {
  assert.equal(validateFeedUrl(DEFAULT_FEED_URL), null);
  assert.equal(validateFeedUrl("  https://example.com/feed.xml "), null);
  assert.ok(validateFeedUrl(""));
  assert.ok(validateFeedUrl("no es una url"));
  assert.ok(validateFeedUrl("file:///etc/passwd"));
  assert.ok(validateFeedUrl("javascript:alert(1)"));
  assert.ok(validateFeedUrl("https://user:pass@example.com/feed.xml"));
});

test("leer un feed manda la URL al backend como JSON", async (t) => {
  const result = {
    feedTitle: "SecIntel",
    feedUrl: DEFAULT_FEED_URL,
    insecureTransport: true,
    total: 12,
    created: 12,
    updated: 0,
    suspicious: 9,
    knownExploited: 1,
  };
  const { baseUrl, calls } = await startFeedServer(t, 200, result);
  const repository = new HttpVulnerabilityRepository(baseUrl, async () => "token-123");

  assert.deepEqual(
    await createImportThreatFeed(repository)(` ${DEFAULT_FEED_URL} `),
    result,
  );
  assert.equal(calls.length, 1);

  const [call] = calls;
  assert.equal(call.url, "/api/v1/feeds/import");
  assert.equal(call.method, "POST");
  assert.match(call.contentType ?? "", /^application\/json(?:;|$)/i);
  assert.deepEqual(JSON.parse(call.body), { url: DEFAULT_FEED_URL });
});

test("el error del backend (dominio no permitido) llega en español", async (t) => {
  const message = "El dominio evil.example no está en la lista de feeds permitidos";
  const { baseUrl } = await startFeedServer(t, 400, { error: message });
  const repository = new HttpVulnerabilityRepository(baseUrl, async () => "token-123");

  await assert.rejects(
    createImportThreatFeed(repository)("https://evil.example/feed.xml"),
    (error: unknown) =>
      error instanceof ApiError &&
      error.status === 400 &&
      error.message === message,
  );
});

test("una URL inválida no llega al backend", async (t) => {
  const { baseUrl, calls } = await startFeedServer(t, 200, {});
  const repository = new HttpVulnerabilityRepository(baseUrl, async () => "token-123");

  await assert.rejects(
    createImportThreatFeed(repository)("ftp://example.com/f.xml"),
    /http/,
  );
  assert.equal(calls.length, 0);
});

test("los avisos se ordenan por severidad y luego por fecha", () => {
  const sorted = sortAdvisories([
    advisory({ id: "medium", severity: "medium", publishedAt: "2026-11-03T12:00:00Z" }),
    advisory({ id: "none" }),
    advisory({ id: "critical-old", severity: "critical", publishedAt: "2026-11-01T00:00:00Z" }),
    advisory({ id: "critical-new", severity: "critical", publishedAt: "2026-11-03T00:00:00Z" }),
  ]);

  assert.deepEqual(sorted.map((a) => a.id), ["critical-new", "critical-old", "medium", "none"]);
});

test("el resumen cuenta críticos, KEV y sospechosos", () => {
  assert.deepEqual(
    summarizeAdvisories([
      advisory({ severity: "critical", knownExploited: true }),
      advisory({ severity: "critical", suspicious: true }),
      advisory({ severity: "high", suspicious: true }),
    ]),
    { total: 3, critical: 2, knownExploited: 1, suspicious: 2 },
  );
});

test("solo se enlazan URLs http(s)", () => {
  assert.equal(
    safeHref("https://secintel-feeds.net/vuln/CVE-2026-2290"),
    "https://secintel-feeds.net/vuln/CVE-2026-2290",
  );
  assert.equal(safeHref("javascript:alert(1)"), null);
  assert.equal(safeHref("data:text/html,hola"), null);
  assert.equal(safeHref(null), null);
});

test("la demo no tiene avisos y pide el backend para leer feeds", async () => {
  const repository = new MockVulnerabilityRepository();
  assert.deepEqual(await repository.listFeedAdvisories(), []);
  await assert.rejects(repository.importFeed(), /NEXT_PUBLIC_API_URL/);
});