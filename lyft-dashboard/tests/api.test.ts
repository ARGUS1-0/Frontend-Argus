import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test, type TestContext } from "node:test";

import {
  createUpdateVulnerabilityStatus,
  validateStatusChange,
} from "../src/modules/vulnerabilities/application/update-vulnerability-status";
import { validateNessusFile } from "../src/modules/vulnerabilities/application/upload-nessus-scan";
import {
  ApiError,
  HttpVulnerabilityRepository,
} from "../src/modules/vulnerabilities/infrastructure/http-vulnerability.repository";
import { MockVulnerabilityRepository } from "../src/modules/vulnerabilities/infrastructure/mock-vulnerability.repository";

interface ReceivedRequest {
  url: string | undefined;
  method: string | undefined;
  authorization: string | undefined;
  contentType: string | undefined;
  body: Buffer;
}

async function startTestServer(
  t: TestContext,
  status: number,
  responseBody: unknown,
) {
  const calls: ReceivedRequest[] = [];

  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];

    for await (const chunk of request) {
      chunks.push(chunk);
    }

    calls.push({
      url: request.url,
      method: request.method,
      authorization: request.headers.authorization,
      contentType: request.headers["content-type"],
      body: Buffer.concat(chunks),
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

async function readUploadedFile(call: ReceivedRequest): Promise<File> {
  const { contentType } = call;
  assert.ok(contentType, "La petición debe incluir Content-Type");
  assert.ok(contentType.startsWith("multipart/form-data;"));
  assert.ok(contentType.includes("boundary="));

  const response = new Response(new Uint8Array(call.body), {
    headers: { "Content-Type": contentType },
  });

  const form = await response.formData();
  const file = form.get("file");
  assert.ok(file instanceof File);
  return file;
}

test("un falso positivo exige justificación; los demás estados no", () => {
  assert.ok(validateStatusChange({ status: "false_positive", justification: "  " }));
  assert.equal(
    validateStatusChange({
      status: "false_positive",
      justification: "Parche aplicado",
    }),
    null,
  );
  assert.equal(validateStatusChange({ status: "resolved" }), null);
});

test("el repositorio HTTP manda el ID token de Firebase y el cambio de estado", async (t) => {
  const { baseUrl, calls } = await startTestServer(t, 200, {
    id: "v-1",
    status: "false_positive",
  });

  const repository = new HttpVulnerabilityRepository(`${baseUrl}/`, async () => "token-123");

  const updated = await createUpdateVulnerabilityStatus(repository)("v-1", {
    status: "false_positive",
    justification: "  Versión parcheada  ",
  });

  assert.equal(updated.status, "false_positive");
  assert.equal(calls.length, 1);

  const [call] = calls;
  assert.equal(call.url, "/api/v1/vulnerabilities/v-1/status");
  assert.equal(call.method, "PATCH");
  assert.equal(call.authorization, "Bearer token-123");
  assert.deepEqual(JSON.parse(call.body.toString("utf8")), {
    status: "false_positive",
    justification: "Versión parcheada",
  });
});

test("sin sesión o con 401 el repositorio falla con un mensaje en español", async (t) => {
  const { baseUrl, calls } = await startTestServer(t, 401, {
    error: "Invalid or expired Firebase ID token",
  });

  await assert.rejects(
    new HttpVulnerabilityRepository(baseUrl, async () => null).list(),
    (error: unknown) => error instanceof ApiError && error.status === 401,
  );
  assert.equal(calls.length, 0, "sin token no se llama al backend");

  await assert.rejects(
    new HttpVulnerabilityRepository(baseUrl, async () => "expired").list(),
    (error: unknown) =>
      error instanceof ApiError &&
      error.status === 401 &&
      /sesión expiró/.test(error.message),
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].authorization, "Bearer expired");
});

test("el CSV de Nessus se sube como multipart sin forzar Content-Type JSON", async (t) => {
  const { baseUrl, calls } = await startTestServer(t, 202, {
    scan_id: "scan-1",
    topic: "nessus-raw-events",
    published: 4,
  });
  const repository = new HttpVulnerabilityRepository(baseUrl, async () => "token-123");
  const contents = "Plugin ID,Risk\n100634,Critical\n";

  const result = await repository.uploadNessusScan(
    new File([contents], "argus1_scan.csv", { type: "text/csv" }),
  );

  assert.deepEqual(result, { scanId: "scan-1", published: 4 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/v1/ingest/nessus");
  assert.equal(calls[0].method, "POST");

  const file = await readUploadedFile(calls[0]);
  assert.equal(file.name, "argus1_scan.csv");
  assert.equal(await file.text(), contents);
});

test("solo se aceptan CSV o XML de Nessus no vacíos de hasta 50 MB", () => {
  assert.ok(validateNessusFile({ name: "scan.pdf", size: 10 }));
  assert.ok(validateNessusFile({ name: "scan.csv", size: 0 }));
  assert.ok(validateNessusFile({ name: "scan.csv", size: 51 * 1024 * 1024 }));
  assert.ok(validateNessusFile({ name: "scan.xml", size: 0 }));
  assert.equal(validateNessusFile({ name: "Argus1.CSV", size: 10 }), null);
  assert.equal(validateNessusFile({ name: "argus1_scan.xml", size: 10 }), null);
  assert.equal(validateNessusFile({ name: "Argus1.NESSUS", size: 10 }), null);
});

test("el XML de Nessus se sube por el mismo endpoint", async (t) => {
  const { baseUrl, calls } = await startTestServer(t, 202, {
    scan_id: "scan-2",
    topic: "nessus-raw-events",
    published: 1,
  });
  const repository = new HttpVulnerabilityRepository(baseUrl, async () => "token-123");

  const result = await repository.uploadNessusScan(
    new File(["<NessusClientData_v2/>"], "argus1_scan.nessus", {
      type: "application/xml",
    }),
  );

  assert.deepEqual(result, { scanId: "scan-2", published: 1 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/v1/ingest/nessus");

  const file = await readUploadedFile(calls[0]);
  assert.equal(file.name, "argus1_scan.nessus");
});

test("la demo permite cambiar el estado sin alterar los datos base", async () => {
  const repository = new MockVulnerabilityRepository();
  await repository.updateStatus("DEMO-001", { status: "resolved" });

  const items = await repository.list();
  assert.equal(items.find((item) => item.id === "DEMO-001")?.status, "resolved");

  const fresh = await new MockVulnerabilityRepository().list();
  assert.equal(fresh.find((item) => item.id === "DEMO-001")?.status, "open");
});