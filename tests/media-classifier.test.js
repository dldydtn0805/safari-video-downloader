const assert = require("node:assert/strict");
const test = require("node:test");

const {
  classifyMedia,
  extensionFromUrl,
  isLikelySegmentUrl,
  isPlaybackItemSupported,
  makeRuntimeItem,
  normalizeCaptureChunkRequest,
  normalizeCaptureProgress,
  normalizeContentType,
} = require("../extension/background.js");
const { installPageDetector } = require("../extension/page-detector.js");

test("HLS playlist URLs are detected with query strings", () => {
  assert.deepEqual(
    classifyMedia("https://media.example/master.m3u8?token=abc"),
    {
      format: "HLS",
      kind: "manifest",
      reusable: true,
    },
  );
  assert.equal(
    extensionFromUrl("https://media.example/master.m3u8?token=abc"),
    "m3u8",
  );
});

test("encoded HLS URLs inside query parameters are detected", () => {
  const url =
    "https://api.example/play?source=https%3A%2F%2Fcdn.example%2Flive%2Fmaster.m3u8";
  assert.equal(extensionFromUrl(url), "m3u8");
  assert.equal(classifyMedia(url).format, "HLS");
});

test("extensionless HLS and DASH responses are detected by Content-Type", () => {
  assert.equal(
    classifyMedia(
      "https://media.example/playback/123",
      "application/vnd.apple.mpegurl",
    ).format,
    "HLS",
  );
  assert.equal(
    classifyMedia(
      "https://media.example/manifest/123",
      "application/dash+xml; charset=utf-8",
    ).format,
    "DASH",
  );
});

test("DASH and direct video URL extensions are classified", () => {
  assert.equal(
    classifyMedia("https://media.example/stream.mpd").format,
    "DASH",
  );
  assert.equal(classifyMedia("https://media.example/movie.mp4").format, "MP4");
  assert.equal(
    classifyMedia("https://media.example/movie.webm").format,
    "WEBM",
  );
  assert.equal(classifyMedia("https://media.example/movie.mov").format, "MOV");
});

test("extensionless video responses and media requests are classified", () => {
  assert.equal(
    classifyMedia(
      "https://media.example/playback/123",
      "video/mp4; codecs=avc1",
    ).format,
    "MP4",
  );
  assert.equal(
    classifyMedia("https://media.example/playback/456", "", "media").format,
    "MEDIA",
  );
});

test("known segment requests are ignored even when their MIME is video-like", () => {
  assert.equal(isLikelySegmentUrl("https://cdn.example/chunk-001.m4s"), true);
  assert.equal(
    classifyMedia("https://cdn.example/chunk-001.m4s", "video/mp4"),
    null,
  );
  assert.equal(
    classifyMedia("https://cdn.example/segment/001", "video/mp2t", "media"),
    null,
  );
});

test("unrelated resources are ignored", () => {
  assert.equal(
    classifyMedia("https://static.example/image.jpg", "image/jpeg"),
    null,
  );
  assert.equal(classifyMedia("data:video/mp4;base64,AAAA", "video/mp4"), null);
});

test("Content-Type values are normalized", () => {
  assert.equal(normalizeContentType("Video/MP4; codecs=avc1"), "video/mp4");
});

test("runtime-only streams are labeled as non-reusable", () => {
  const item = makeRuntimeItem("webrtc", "", "video-element");
  assert.equal(item.format, "WEBRTC");
  assert.equal(item.kind, "runtime");
  assert.equal(item.reusable, false);
  assert.equal(item.url, null);
});

test("completed safe captures can create playback sessions", () => {
  const capture = {
    kind: "runtime",
    replayable: true,
    captureId: "blob-1",
    captureComplete: true,
    captureTruncated: false,
    captureEncrypted: false,
  };
  assert.equal(isPlaybackItemSupported(capture), true);
  assert.equal(
    isPlaybackItemSupported({ ...capture, captureComplete: false }),
    false,
  );
  assert.equal(
    isPlaybackItemSupported({ ...capture, captureEncrypted: true }),
    false,
  );
});

test("capture transfer ranges are bounded to 512KB", () => {
  assert.deepEqual(normalizeCaptureChunkRequest(0, 512 * 1024), {
    offset: 0,
    length: 512 * 1024,
  });
  assert.equal(normalizeCaptureChunkRequest(-1, 10), null);
  assert.equal(normalizeCaptureChunkRequest(0, 512 * 1024 + 1), null);
});

test("capture progress values are normalized before storage", () => {
  assert.deepEqual(
    normalizeCaptureProgress({
      capturedBytes: 1024.9,
      capturedSeconds: -3,
      totalSeconds: 20,
      capturePercent: 140,
      captureComplete: 1,
      captureTruncated: 0,
      captureEncrypted: false,
      sourceBufferCount: 1.8,
    }),
    {
      capturedBytes: 1024,
      capturedSeconds: 0,
      totalSeconds: 20,
      capturePercent: 100,
      captureComplete: true,
      captureTruncated: false,
      captureEncrypted: false,
      sourceBufferCount: 1,
    },
  );
});

test("page detector reports extensionless fetch and XHR responses by Content-Type", async () => {
  const originalWindow = global.window;
  const originalXMLHttpRequest = global.XMLHttpRequest;
  const originalCreateObjectURL = URL.createObjectURL;
  const messages = [];

  class FakeXMLHttpRequest {
    addEventListener(type, listener) {
      if (type === "load") this.loadListener = listener;
    }

    getResponseHeader(name) {
      return name.toLowerCase() === "content-type"
        ? "application/dash+xml"
        : "";
    }

    open() {}

    send() {
      this.responseURL = "https://media.example/manifest/456";
      this.loadListener();
    }
  }

  global.window = {
    addEventListener: () => {},
    fetch: async () => ({
      url: "https://media.example/playback/123",
      headers: {
        get: () => "application/vnd.apple.mpegurl",
      },
    }),
    postMessage: (message) => messages.push(message),
  };
  global.XMLHttpRequest = FakeXMLHttpRequest;
  URL.createObjectURL = undefined;

  try {
    installPageDetector();
    await global.window.fetch("https://media.example/playback/123");
    const xhr = new global.XMLHttpRequest();
    xhr.open("GET", "https://media.example/manifest/456");
    xhr.send();

    assert.deepEqual(
      messages.map((message) => [message.type, message.payload?.source]),
      [
        ["DETECTOR_READY", undefined],
        ["MEDIA_CANDIDATE", "page-fetch"],
        ["MEDIA_CANDIDATE", "page-xhr"],
      ],
    );
  } finally {
    global.window = originalWindow;
    global.XMLHttpRequest = originalXMLHttpRequest;
    URL.createObjectURL = originalCreateObjectURL;
  }
});
