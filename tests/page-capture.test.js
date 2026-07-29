const assert = require("node:assert/strict");
const test = require("node:test");

const { installPageDetector } = require("../extension/page-detector.js");

function createPageEnvironment() {
  const messages = [];
  const listeners = new Map();
  let objectUrlSequence = 0;
  const windowMock = {
    addEventListener(type, listener) {
      listeners.set(type, listener);
    },
    fetch: async () => {
      throw new Error("not implemented");
    },
    postMessage(message) {
      messages.push(message);
    },
  };

  return {
    listeners,
    messages,
    windowMock,
    createObjectURL() {
      objectUrlSequence += 1;
      return `blob:https://media.example/${objectUrlSequence}`;
    },
  };
}

function requestCapture(environment, captureId, requestId = "prepare-1") {
  environment.listeners.get("message")({
    source: environment.windowMock,
    data: {
      channel: "video-link-tracker",
      type: "MEDIA_CAPTURE_REQUEST",
      requestId,
      captureId,
      operation: "prepare",
    },
  });
  return environment.messages.find(
    (message) =>
      message.type === "MEDIA_CAPTURE_RESULT" &&
      message.requestId === requestId,
  ).result;
}

async function requestCaptureChunk(
  environment,
  captureId,
  offset,
  length,
  requestId = "read-1",
) {
  environment.listeners.get("message")({
    source: environment.windowMock,
    data: {
      channel: "video-link-tracker",
      type: "MEDIA_CAPTURE_REQUEST",
      requestId,
      captureId,
      operation: "read",
      offset,
      length,
    },
  });
  await new Promise((resolve) => setImmediate(resolve));
  return environment.messages.find(
    (message) =>
      message.type === "MEDIA_CAPTURE_RESULT" &&
      message.requestId === requestId,
  ).result;
}

test("page video Blobs are prepared and transferred without navigating to their Blob URL", async () => {
  const originalWindow = global.window;
  const originalDocument = global.document;
  const originalXMLHttpRequest = global.XMLHttpRequest;
  const originalCreateObjectURL = URL.createObjectURL;
  const environment = createPageEnvironment();
  global.window = environment.windowMock;
  global.document = { addEventListener: () => {} };
  global.XMLHttpRequest = class FakeXMLHttpRequest {
    open() {}

    send() {}
  };
  URL.createObjectURL = environment.createObjectURL;

  try {
    installPageDetector();
    URL.createObjectURL(new Blob(["video"], { type: "video/mp4" }));
    const runtime = environment.messages.find(
      (message) =>
        message.type === "MEDIA_RUNTIME" &&
        message.payload.runtimeType === "blob",
    );
    const result = requestCapture(environment, runtime.payload.captureId);

    assert.equal(result.ok, true);
    assert.equal(result.playerUrl, undefined);
    assert.equal(result.byteLength, 5);
    assert.equal(result.contentType, "video/mp4");
    assert.equal(result.fileName, "captured-video.mp4");
    const chunk = await requestCaptureChunk(
      environment,
      runtime.payload.captureId,
      0,
      5,
    );
    assert.equal(chunk.ok, true);
    assert.equal(chunk.done, true);
    assert.equal(Buffer.from(chunk.data, "base64").toString(), "video");
    const progress = environment.messages.find(
      (message) => message.type === "MEDIA_CAPTURE_PROGRESS",
    );
    assert.equal(progress.payload.captureComplete, true);
    assert.equal(progress.payload.capturePercent, 100);
    assert.equal(progress.payload.capturedBytes, 5);
  } finally {
    global.window = originalWindow;
    global.document = originalDocument;
    global.XMLHttpRequest = originalXMLHttpRequest;
    URL.createObjectURL = originalCreateObjectURL;
  }
});

test("large page Blobs are transferred in bounded ordered chunks", async () => {
  const originalWindow = global.window;
  const originalDocument = global.document;
  const originalXMLHttpRequest = global.XMLHttpRequest;
  const originalCreateObjectURL = URL.createObjectURL;
  const environment = createPageEnvironment();
  const chunkSize = 512 * 1024;
  const originalBytes = new Uint8Array(chunkSize + 3);
  originalBytes.fill(7);
  originalBytes.set([1, 2, 3], chunkSize);
  global.window = environment.windowMock;
  global.document = { addEventListener: () => {} };
  global.XMLHttpRequest = class FakeXMLHttpRequest {
    open() {}

    send() {}
  };
  URL.createObjectURL = environment.createObjectURL;

  try {
    installPageDetector();
    URL.createObjectURL(new Blob([originalBytes], { type: "video/mp4" }));
    const runtime = environment.messages.find(
      (message) =>
        message.type === "MEDIA_RUNTIME" &&
        message.payload.runtimeType === "blob",
    );
    const prepared = requestCapture(
      environment,
      runtime.payload.captureId,
      "prepare-large",
    );
    const first = await requestCaptureChunk(
      environment,
      runtime.payload.captureId,
      0,
      chunkSize,
      "read-large-1",
    );
    const second = await requestCaptureChunk(
      environment,
      runtime.payload.captureId,
      chunkSize,
      3,
      "read-large-2",
    );

    assert.equal(prepared.byteLength, chunkSize + 3);
    assert.equal(first.byteLength, chunkSize);
    assert.equal(first.done, false);
    assert.equal(second.byteLength, 3);
    assert.equal(second.done, true);
    assert.deepEqual([...Buffer.from(second.data, "base64")], [1, 2, 3]);
  } finally {
    global.window = originalWindow;
    global.document = originalDocument;
    global.XMLHttpRequest = originalXMLHttpRequest;
    URL.createObjectURL = originalCreateObjectURL;
  }
});

test("completed single-buffer MSE captures produce transferable media bytes", async () => {
  const originalWindow = global.window;
  const originalDocument = global.document;
  const originalXMLHttpRequest = global.XMLHttpRequest;
  const originalMediaSource = global.MediaSource;
  const originalSourceBuffer = global.SourceBuffer;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalMuxer = global.VideoReplayMseMuxer;
  const environment = createPageEnvironment();
  const normalizeCalls = [];

  class FakeSourceBuffer {
    appendBuffer() {}
  }

  class FakeMediaSource {
    constructor() {
      this.readyState = "ended";
    }

    addSourceBuffer() {
      return new FakeSourceBuffer();
    }
  }

  global.window = environment.windowMock;
  global.document = { addEventListener: () => {} };
  global.XMLHttpRequest = class FakeXMLHttpRequest {
    open() {}

    send() {}
  };
  global.MediaSource = FakeMediaSource;
  global.SourceBuffer = FakeSourceBuffer;
  global.VideoReplayMseMuxer = {
    normalizeSingleMp4Buffer(source) {
      normalizeCalls.push(source);
      return new Uint8Array([0, 0, 0, 8, 0x6d, 0x64, 0x61, 0x74]);
    },
  };
  URL.createObjectURL = environment.createObjectURL;

  try {
    installPageDetector();
    const mediaSource = new FakeMediaSource();
    URL.createObjectURL(mediaSource);
    const sourceBuffer = mediaSource.addSourceBuffer(
      'video/mp4; codecs="avc1.640028,mp4a.40.2"',
    );
    sourceBuffer.appendBuffer(
      new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]),
    );
    const runtime = environment.messages.find(
      (message) =>
        message.type === "MEDIA_RUNTIME" &&
        message.payload.runtimeType === "mediasource",
    );
    const result = requestCapture(environment, runtime.payload.captureId);

    assert.equal(result.ok, true);
    assert.equal(result.fileName, "captured-video.mp4");
    assert.ok(result.byteLength > 0);
    const chunk = await requestCaptureChunk(
      environment,
      runtime.payload.captureId,
      0,
      result.byteLength,
    );
    assert.equal(chunk.ok, true);
    assert.equal(Buffer.from(chunk.data, "base64").byteLength, 8);
    assert.equal(normalizeCalls.length, 1);
    assert.equal(
      normalizeCalls[0].contentType,
      'video/mp4; codecs="avc1.640028,mp4a.40.2"',
    );
    const progress = environment.messages
      .filter((message) => message.type === "MEDIA_CAPTURE_PROGRESS")
      .at(-1);
    assert.equal(progress.payload.captureComplete, true);
    assert.equal(progress.payload.capturePercent, 100);
    assert.equal(progress.payload.capturedBytes, 8);
  } finally {
    global.window = originalWindow;
    global.document = originalDocument;
    global.XMLHttpRequest = originalXMLHttpRequest;
    global.MediaSource = originalMediaSource;
    global.SourceBuffer = originalSourceBuffer;
    global.VideoReplayMseMuxer = originalMuxer;
    URL.createObjectURL = originalCreateObjectURL;
  }
});

test("completed split MSE captures are muxed into one MP4 replay page", () => {
  const originalWindow = global.window;
  const originalDocument = global.document;
  const originalXMLHttpRequest = global.XMLHttpRequest;
  const originalMediaSource = global.MediaSource;
  const originalSourceBuffer = global.SourceBuffer;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalMuxer = global.VideoReplayMseMuxer;
  const environment = createPageEnvironment();
  const muxCalls = [];

  class FakeSourceBuffer {
    appendBuffer() {}
  }

  class FakeMediaSource {
    constructor() {
      this.readyState = "ended";
    }

    addSourceBuffer() {
      return new FakeSourceBuffer();
    }
  }

  global.window = environment.windowMock;
  global.document = { addEventListener: () => {} };
  global.XMLHttpRequest = class FakeXMLHttpRequest {
    open() {}

    send() {}
  };
  global.MediaSource = FakeMediaSource;
  global.SourceBuffer = FakeSourceBuffer;
  global.VideoReplayMseMuxer = {
    muxSeparatedMp4Buffers(sources) {
      muxCalls.push(sources);
      return new Uint8Array([0, 0, 0, 8, 0x6d, 0x64, 0x61, 0x74]);
    },
  };
  URL.createObjectURL = environment.createObjectURL;

  try {
    installPageDetector();
    const mediaSource = new FakeMediaSource();
    URL.createObjectURL(mediaSource);
    const videoBuffer = mediaSource.addSourceBuffer(
      'video/mp4; codecs="avc1.640028"',
    );
    const audioBuffer = mediaSource.addSourceBuffer(
      'audio/mp4; codecs="mp4a.40.2"',
    );
    videoBuffer.appendBuffer(new Uint8Array([1, 2, 3]));
    audioBuffer.appendBuffer(new Uint8Array([4, 5, 6]));

    const runtime = environment.messages.find(
      (message) =>
        message.type === "MEDIA_RUNTIME" &&
        message.payload.runtimeType === "mediasource",
    );
    const result = requestCapture(environment, runtime.payload.captureId);

    assert.equal(result.ok, true);
    assert.equal(result.fileName, "captured-video.mp4");
    assert.equal(result.byteLength, 8);
    assert.equal(muxCalls.length, 1);
    assert.deepEqual(
      muxCalls[0].map((source) => source.contentType),
      ['video/mp4; codecs="avc1.640028"', 'audio/mp4; codecs="mp4a.40.2"'],
    );
  } finally {
    global.window = originalWindow;
    global.document = originalDocument;
    global.XMLHttpRequest = originalXMLHttpRequest;
    global.MediaSource = originalMediaSource;
    global.SourceBuffer = originalSourceBuffer;
    global.VideoReplayMseMuxer = originalMuxer;
    URL.createObjectURL = originalCreateObjectURL;
  }
});

test("active MSE captures report bytes, buffered time, and percentage", async () => {
  const originalWindow = global.window;
  const originalDocument = global.document;
  const originalXMLHttpRequest = global.XMLHttpRequest;
  const originalMediaSource = global.MediaSource;
  const originalSourceBuffer = global.SourceBuffer;
  const originalCreateObjectURL = URL.createObjectURL;
  const environment = createPageEnvironment();

  class FakeSourceBuffer {
    constructor() {
      this.listeners = new Map();
      this.rangeStart = 0;
      this.rangeEnd = 4;
      this.buffered = {
        length: 1,
        start: () => this.rangeStart,
        end: () => this.rangeEnd,
      };
    }

    addEventListener(type, listener) {
      this.listeners.set(type, listener);
    }

    appendBuffer() {
      this.listeners.get("updateend")?.();
    }
  }

  class FakeMediaSource {
    constructor() {
      this.readyState = "open";
      this.duration = 8;
    }

    addEventListener() {}

    addSourceBuffer() {
      return new FakeSourceBuffer();
    }
  }

  global.window = environment.windowMock;
  global.document = { addEventListener: () => {} };
  global.XMLHttpRequest = class FakeXMLHttpRequest {
    open() {}

    send() {}
  };
  global.MediaSource = FakeMediaSource;
  global.SourceBuffer = FakeSourceBuffer;
  URL.createObjectURL = environment.createObjectURL;

  try {
    installPageDetector();
    const mediaSource = new FakeMediaSource();
    URL.createObjectURL(mediaSource);
    const sourceBuffer = mediaSource.addSourceBuffer("video/mp4");
    sourceBuffer.appendBuffer(
      new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]),
    );
    await new Promise((resolve) => setTimeout(resolve, 300));

    const progress = environment.messages
      .filter((message) => message.type === "MEDIA_CAPTURE_PROGRESS")
      .at(-1).payload;
    assert.equal(progress.capturedBytes, 8);
    assert.equal(progress.capturedSeconds, 4);
    assert.equal(progress.totalSeconds, 8);
    assert.equal(progress.capturePercent, 50);
    assert.equal(progress.captureComplete, false);

    sourceBuffer.rangeStart = 4;
    sourceBuffer.rangeEnd = 8;
    sourceBuffer.appendBuffer(
      new Uint8Array([0, 0, 0, 8, 0x6d, 0x6f, 0x6f, 0x66]),
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    const laterProgress = environment.messages
      .filter((message) => message.type === "MEDIA_CAPTURE_PROGRESS")
      .at(-1).payload;
    assert.equal(laterProgress.capturedBytes, 16);
    assert.equal(laterProgress.capturedSeconds, 8);
    assert.equal(laterProgress.capturePercent, 99.9);
  } finally {
    global.window = originalWindow;
    global.document = originalDocument;
    global.XMLHttpRequest = originalXMLHttpRequest;
    global.MediaSource = originalMediaSource;
    global.SourceBuffer = originalSourceBuffer;
    URL.createObjectURL = originalCreateObjectURL;
  }
});
