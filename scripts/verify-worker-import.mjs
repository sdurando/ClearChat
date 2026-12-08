import assert from "node:assert/strict";
import { readFile, readdir, realpath } from "node:fs/promises";
import { resolve, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { createContext, SourceTextModule } from "node:vm";
import { webcrypto } from "node:crypto";
import * as idb from "fake-indexeddb";

// Execute the actual production module graph, not Vite's source-test transform.
// A fresh fake IndexedDB avoids any access to the user's extension data.
const root = await realpath(resolve(dirname(fileURLToPath(import.meta.url)), "../dist"));
const manifest = JSON.parse(await readFile(resolve(root, "manifest.json"), "utf8"));
let listener;
let onWebPermissionAdded, onWebPermissionRemoved;
let blockDynamicImports = false;
const event = { addListener() {} };
const context = createContext({
  console, ...idb, indexedDB: new idb.IDBFactory(), crypto: webcrypto,
  TextEncoder, TextDecoder, URL, URLSearchParams, Blob, Response, Request, Headers, atob, btoa,
  AbortController, AbortSignal, DOMException, Event, performance, navigator: {},
  setTimeout: (...args) => setTimeout(...args).unref(), clearTimeout, setInterval, clearInterval, queueMicrotask,
  fetch: () => { throw new Error("Unexpected network request in worker import test"); },
  chrome: {
    action: { onClicked: event }, alarms: { onAlarm: event }, tabs: { onUpdated: event },
    permissions: { onAdded: { addListener(fn) { onWebPermissionAdded = fn; } }, onRemoved: { addListener(fn) { onWebPermissionRemoved = fn; } } },
    runtime: { onInstalled: event, onStartup: event, onMessage: { addListener(fn) { listener = fn; } }, sendMessage: async () => undefined },
  },
});
assert.equal(context.document, undefined);
assert.equal(context.window, undefined);
const modules = new Map();
async function moduleAt(path) {
  path = resolve(path);
  assert.ok(!relative(root, path).startsWith(".."), "Worker imports must stay in the build");
  if (!modules.has(path)) modules.set(path, new SourceTextModule(await readFile(path, "utf8"), {
    context, identifier: path,
    initializeImportMeta(meta) { meta.url = new URL(`file:///${path.replaceAll("\\", "/")}`).href; },
    async importModuleDynamically(specifier, importer) {
      if (blockDynamicImports) throw new TypeError("Dynamic imports are unavailable in the extension service worker");
      const loaded = await moduleAt(resolve(dirname(importer.identifier), specifier));
      if (loaded.status === "unlinked") await loaded.link(linker);
      if (loaded.status === "linked") await loaded.evaluate();
      return loaded;
    },
  }));
  return modules.get(path);
}
const linker = (specifier, importer) => moduleAt(resolve(dirname(importer.identifier), specifier));
const entry = await moduleAt(resolve(root, manifest.background.service_worker));
await entry.link(linker); await entry.evaluate();
assert.equal(typeof listener, "function");
const conversationId = "worker-dom-regression";
const capture = (content, capturedAt) => ({
  conversation: { id: conversationId, title: "Worker import", platform: "chatgpt", url: "", updatedAt: capturedAt, messageCount: 1 },
  messages: [{ id: "worker-message", conversationId, platformMessageId: "worker-message", content, preview: content, role: "assistant", messageIndex: 0, contentHash: content, createdAt: 1, updatedAt: capturedAt }],
  capturedAt,
});
async function send(content, at) {
  let timer;
  try {
    const response = await Promise.race([
      new Promise(resolveReply => listener({ type: "ATLAS_CAPTURE_BATCH", capture: capture(content, at) }, {}, resolveReply)),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Worker did not reply")), 5000); }),
    ]);
    assert.equal(response?.ok, true, `Production worker capture failed: ${JSON.stringify(response)}`);
  } finally { clearTimeout(timer); }
}
await send("Original imported content", 1);
await send("Original imported content", 2);
await send("Updated imported content", 3);
await new Promise(resolveWait => setTimeout(resolveWait, 20));
const databases = await context.indexedDB.databases();
assert.equal(databases.length, 1);
const request = context.indexedDB.open(databases[0].name);
const db = await new Promise((resolveDb, reject) => { request.onsuccess = () => resolveDb(request.result); request.onerror = () => reject(request.error); });
const read = store => new Promise((resolveRows, reject) => { const req = db.transaction(store).objectStore(store).getAll(); req.onsuccess = () => resolveRows(req.result); req.onerror = () => reject(req.error); });
const rows = await read("messages");
assert.equal(rows.length, 1); assert.equal(rows[0].content, "Updated imported content");
assert.equal((await read("conversations"))[0].messageCount, 1);
assert.equal(await read("messageSearchDocuments").then(rows => rows.length), 0, "Import worker must not eagerly load a page's search index");
// Exercise the production async reply boundary with a closed content channel.
Object.assign(context.chrome.runtime, { id: "atlas", getURL: path => `chrome-extension://atlas/${path}`, getManifest: () => manifest });
for (const type of ["ATLAS_AGENT_CONNECT", "ATLAS_TASK_START_DIRECT", "ATLAS_PAGE_GENERATE", "ATLAS_PAGE_UPDATE", "ATLAS_PAGE_CANCEL"]) {
  assert.equal(listener({ type }, { url: "chrome-extension://atlas/sidecar.html" }, () => assert.fail(`Retired route ${type} should not reply`)), false);
}
Object.assign(context.chrome.tabs, {
  get: async () => ({ id: 42, active: true, url: `https://chatgpt.com/c/${conversationId}` }),
  sendMessage: async (_tabId, message) => {
    if (message.type === "ATLAS_PING") return { ready: true };
    throw new Error("A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received");
  },
});
let sidecarTimer;
try {
  const response = await Promise.race([
    new Promise(resolveReply => {
      assert.equal(listener({ type: "ATLAS_SIDECAR_SYNC", conversationId, tabId: 42 }, { url: "chrome-extension://atlas/sidecar.html?native=1" }, resolveReply), true);
    }),
    new Promise((_, reject) => { sidecarTimer = setTimeout(() => reject(new Error("Production sidecar failure did not reply")), 5000); }),
  ]);
  assert.equal(response?.ok, false); assert.match(response.error, /reach the ChatGPT page/u);
} finally { clearTimeout(sidecarTimer); }
const exportEntry = (await readdir(resolve(root, "assets"))).find(name => /^export-import-worker-.+\.js$/u.test(name));
assert.ok(exportEntry, "The production file-import worker must exist");
const exporter = await moduleAt(resolve(root, "assets", exportEntry));
await exporter.link(linker); await exporter.evaluate();
let exportTimer;
try {
  const done = new Promise((resolveExport, reject) => {
    context.postMessage = response => {
      if (response.type === "done") resolveExport(response.progress);
      if (response.type === "error") reject(new Error(response.message));
    };
    exportTimer = setTimeout(() => reject(new Error("Export import worker did not reply")), 5000);
  });
  const record = { id: "worker-export", title: "JSON import", current_node: "answer", mapping: { answer: { message: { id: "answer", author: { role: "assistant" }, content: { parts: ["Imported JSON source"] } } } } };
  context.onmessage({ data: { file: { name: "conversations.json", text: async () => JSON.stringify([record]) } } });
  const progress = await done;
  assert.equal(progress.failed, 0); assert.equal(progress.added, 1); assert.equal(progress.messages, 1);
  const saved = await read("messages");
  assert.equal(saved.length, 2); assert.ok(saved.some(message => message.content === "Imported JSON source"));
} finally { clearTimeout(exportTimer); }
// Website capture uses the emitted standalone file after permission and rejects writes after revocation.
const optionalSettings = {}, registeredReaders = new Map();
context.chrome.storage = { local: { get: async () => ({...optionalSettings}), set: async values => Object.assign(optionalSettings, values) } };
let hasClaudePermission = true;
context.chrome.permissions.contains = async ({origins}) => hasClaudePermission && origins.every(origin => origin === "https://claude.ai/*");
context.chrome.tabs.query = async () => [];
context.chrome.scripting = {
  getRegisteredContentScripts: async ({ids}) => ids.flatMap(id => registeredReaders.has(id) ? [registeredReaders.get(id)] : []),
  registerContentScripts: async records => { for(const record of records)registeredReaders.set(record.id, record); },
  unregisterContentScripts: async ({ids}) => { for(const id of ids)registeredReaders.delete(id); },
};
async function optionalCommand(message, sender = {}) {
  let timer;
  try { return await Promise.race([
    new Promise(resolveReply => listener(message, sender, resolveReply)),
    new Promise((_, reject) => { timer=setTimeout(()=>reject(new Error(`Worker message ${message.type} did not reply`)),5000); }),
  ]); } finally { clearTimeout(timer); }
}
const pageId = "worker-legacy-page", pageProject = "worker-page-project";
const pageWrite = db.transaction("projectPages", "readwrite");
pageWrite.objectStore("projectPages").put({ id: pageId, projectId: pageProject, title: "Offline page" });
await new Promise((resolveWrite, reject) => { pageWrite.oncomplete = resolveWrite; pageWrite.onabort = () => reject(pageWrite.error); });
const deletePage = { type: "ATLAS_PAGE_DELETE", pageId, projectId: pageProject };
assert.equal((await optionalCommand(deletePage, { id: "atlas", url: "https://example.com/" })).ok, false);
assert.equal((await optionalCommand(deletePage, { id: "atlas", url: "chrome-extension://atlas/atlas.html" })).ok, true);
assert.ok(!(await read("projectPages")).some(page => page.id === pageId));
async function waitForReaderCount(count) {
  for (let attempt = 0; attempt < 100 && registeredReaders.size !== count; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(registeredReaders.size,count);
}
onWebPermissionAdded();
await waitForReaderCount(1);
const registeredReader=registeredReaders.get("atlas-web-capture-claude");
assert.ok(registeredReader?.js.length === 1);
const readerFile=resolve(root,registeredReader.js[0]);
assert.ok(!relative(root,readerFile).startsWith(".."));
assert.ok((await readFile(readerFile,"utf8")).length>0,"Registered page reader must exist in the production build");
const optionalCapture={...capture("Optional page content",4),conversation:{...capture("",4).conversation,id:"claude:worker-page",platform:"claude",source:"claude_dom",url:"https://claude.ai/chat/worker-page"},messages:[{...capture("Optional page content",4).messages[0],id:"claude:worker-page:answer",conversationId:"claude:worker-page"}]};
const optionalSender={url:"https://claude.ai/chat/worker-page"};
assert.equal((await optionalCommand({type:"ATLAS_CAPTURE_BATCH",capture:optionalCapture},optionalSender)).ok,true);
assert.ok((await read("messages")).some(message=>message.content==="Optional page content"));
hasClaudePermission = false;
onWebPermissionRemoved();
await waitForReaderCount(0);
assert.equal((await optionalCommand({type:"ATLAS_CAPTURE_BATCH",capture:optionalCapture},optionalSender)).ok,false);

// Exercise real background message dispatch and reassembly with Chrome's worker import restriction.
const projectId = "worker-file-project";
const desk = db.transaction(["canvases", "focusSessions"], "readwrite");
desk.objectStore("canvases").put({ id: projectId, name: "File fixture" });
desk.objectStore("focusSessions").put({ id: "worker-file-wiki", canvasId: projectId, mode: "work", status: "ready",
  sourceConversationIds: [conversationId], createdAt: 1, updatedAt: 1 });
await new Promise((resolveWrite, reject) => { desk.oncomplete = resolveWrite; desk.onabort = () => reject(desk.error); });
const fileSender = { tab: { id: 42 }, frameId: 0, documentId: "worker-chat-document" };
const sidebarSender = { url: "chrome-extension://atlas/sidecar.html?native=1&tabId=42" };
const chunkSize = 256 * 1024;
const bytes = Buffer.concat([Buffer.alloc(chunkSize, 97), Buffer.from("final chunk")]);
const info = { name: "fixture.md", type: "text/markdown", size: bytes.length };
const received = [];
let armed;
context.chrome.tabs.sendMessage = async (tabId, message, options) => {
  assert.equal(tabId, 42);
  assert.equal(options.frameId, 0);
  if (message.type === "ATLAS_PROJECT_FILE_DRAG_READY") armed = message;
  else if (message.type === "ATLAS_PROJECT_FILE_RECEIVE") received.push(message);
  else throw new Error(`Unexpected file transfer message: ${message.type}`);
  return { ok: true };
};
blockDynamicImports = true;
try {
  const start = await optionalCommand({ type: "ATLAS_PROJECT_FILE_START", projectId, conversationId, manual: true, info }, fileSender);
  assert.equal(start?.ok, true, `Production file collection failed: ${JSON.stringify(start)}`);
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, offset + chunkSize);
    const response = await optionalCommand({ type: "ATLAS_PROJECT_FILE_CHUNK", token: start.token, offset, data: chunk.toString("base64") }, fileSender);
    assert.equal(response?.ok, true);
  }
  assert.equal((await optionalCommand({ type: "ATLAS_PROJECT_FILE_FINISH", token: start.token }, fileSender))?.ok, true);
  const [file] = await read("projectFiles");
  assert.ok(file?.id);
  const token = webcrypto.randomUUID();
  assert.equal((await optionalCommand({ type: "ATLAS_PROJECT_FILE_REUSE", projectId, fileId: file.id, conversationId, tabId: 42, token }, sidebarSender))?.ok, true);
  assert.equal(armed?.token, token);
  const result = await optionalCommand({ type: "ATLAS_PROJECT_FILE_DROP", conversationId, token }, fileSender);
  assert.equal(result?.ok, true, `Production file drop failed: ${JSON.stringify(result)}`);
  assert.deepEqual(received.map(chunk => chunk.offset), [0, chunkSize]);
  assert.ok(received.every(chunk => chunk.token === token && chunk.conversationId === conversationId));
  assert.equal(received[0].info.name, info.name);
  assert.ok(Buffer.concat(received.map(chunk => Buffer.from(chunk.data, "base64"))).equals(bytes));
} finally { blockDynamicImports = false; }
db.close();
console.info("ATLAS_WORKER_IMPORT_OK: production capture, optional reader, JSON import and project file transfer passed without a DOM or user data.");
