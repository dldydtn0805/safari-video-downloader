const assert = require("node:assert/strict");
const test = require("node:test");

const storedValues = {};
const proxiedMessages = [];
const detectorInjections = [];
let runtimeListener;

function selectedValues(keys) {
  if (keys === null) return { ...storedValues };
  const requested = Array.isArray(keys) ? keys : [keys];
  return Object.fromEntries(requested.map((key) => [key, storedValues[key]]));
}

global.chrome = {
  action: {
    setBadgeText: async () => {},
  },
  runtime: {
    onMessage: {
      addListener(listener) {
        runtimeListener = listener;
      },
    },
  },
  storage: {
    local: {
      async get(keys) {
        return selectedValues(keys);
      },
      async remove(keys) {
        const requested = Array.isArray(keys) ? keys : [keys];
        requested.forEach((key) => delete storedValues[key]);
      },
      async set(values) {
        Object.assign(storedValues, values);
      },
    },
  },
  scripting: {
    async executeScript(details) {
      detectorInjections.push(details);
    },
  },
  tabs: {
    async sendMessage(tabId, message, options) {
      proxiedMessages.push({ tabId, message, options });
      if (message.cmd === "PREPARE_MEDIA_CAPTURE") {
        return {
          ok: true,
          byteLength: 5,
          contentType: "video/mp4",
          fileName: "captured-video.mp4",
        };
      }
      return {
        ok: true,
        offset: message.offset,
        byteLength: 5,
        data: Buffer.from("video").toString("base64"),
        done: true,
      };
    },
    onRemoved: { addListener() {} },
    onUpdated: { addListener() {} },
  },
};

require("../extension/background.js");

function sendRuntimeMessage(message) {
  return new Promise((resolve, reject) => {
    const asynchronous = runtimeListener(message, {}, resolve);
    if (!asynchronous) {
      setImmediate(() =>
        reject(new Error("Expected an asynchronous response")),
      );
    }
  });
}

test("capture playback sessions proxy preparation and bounded chunks to the source frame", async () => {
  storedValues["mediaByTab-7"] = {
    "runtime:blob:3": {
      id: "runtime:blob:3",
      kind: "runtime",
      format: "BLOB",
      replayable: true,
      captureId: "blob-1",
      captureComplete: true,
      captureTruncated: false,
      captureEncrypted: false,
      frameId: 3,
    },
  };

  const created = await sendRuntimeMessage({
    cmd: "CREATE_PLAYBACK_SESSION",
    tabId: 7,
    itemId: "runtime:blob:3",
  });
  assert.ok(created.sessionId);

  const prepared = await sendRuntimeMessage({
    cmd: "PREPARE_CAPTURE_TRANSFER",
    sessionId: created.sessionId,
  });
  assert.equal(prepared.ok, true);

  const chunk = await sendRuntimeMessage({
    cmd: "READ_CAPTURE_TRANSFER_CHUNK",
    sessionId: created.sessionId,
    offset: 0,
    length: 5,
  });
  assert.equal(Buffer.from(chunk.data, "base64").toString(), "video");
  assert.deepEqual(proxiedMessages, [
    {
      tabId: 7,
      message: {
        cmd: "PREPARE_MEDIA_CAPTURE",
        captureId: "blob-1",
      },
      options: { frameId: 3 },
    },
    {
      tabId: 7,
      message: {
        cmd: "READ_MEDIA_CAPTURE_CHUNK",
        captureId: "blob-1",
        offset: 0,
        length: 5,
      },
      options: { frameId: 3 },
    },
  ]);
});

test("popup-triggered detection injects an idempotent scanner into the active tab", async () => {
  const response = await sendRuntimeMessage({
    cmd: "ENSURE_TAB_DETECTOR",
    tabId: 9,
  });
  assert.deepEqual(response, { ok: true });
  assert.deepEqual(detectorInjections, [
    {
      target: { tabId: 9 },
      files: ["capture-speed.js", "media-detector.js"],
    },
  ]);
});
