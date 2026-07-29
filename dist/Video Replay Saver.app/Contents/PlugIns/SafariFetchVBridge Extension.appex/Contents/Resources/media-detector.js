(function installMediaDetector() {
  const installationMarker = "__videoReplayMediaDetectorInstalled__";
  const existingInstallation = globalThis[installationMarker];
  if (existingInstallation?.scan) {
    existingInstallation.scan();
    return;
  }

  const api = globalThis.browser ?? globalThis.chrome;
  const reported = new Set();
  const captureRequests = new Map();
  const channel = "video-link-tracker";
  let captureRequestSequence = 0;
  const speedController = globalThis.CaptureSpeed.createCaptureSpeedController({
    documentRef: document,
    isVideoElement: (element) => element instanceof HTMLVideoElement,
    onChange: ({ active, captureId, playbackRate }) => {
      sendMessage({
        cmd: "REPORT_CAPTURE_SPEED",
        active,
        captureId,
        playbackRate,
        runtimeType: "mediasource",
      });
    },
  });
  const mediaUrlPattern =
    /\.(?:m3u8?|mpd|mp4|m4v|mov|webm|ogv|mkv|avi)(?:$|[?#&])/i;
  const mediaContentTypePattern =
    /^(?:video\/|application\/(?:vnd\.apple\.mpegurl|x-mpegurl|dash\+xml|mp4)|audio\/x?-?mpegurl)/i;

  function sendMessage(message) {
    try {
      const result = api.runtime.sendMessage(message);
      result?.catch?.(() => {});
    } catch {
      // Detection must never interfere with the page.
    }
  }

  function report(
    url,
    { contentType = "", source = "page", requestType = "", force = false } = {},
  ) {
    if (!url) return;

    if (url.startsWith("blob:")) {
      sendMessage({
        cmd: "REPORT_RUNTIME",
        runtimeType: "blob",
        contentType,
        source,
      });
      return;
    }

    if (
      !force &&
      !mediaUrlPattern.test(url) &&
      !mediaContentTypePattern.test(contentType)
    )
      return;

    const key = `${url}|${contentType}`;
    if (reported.has(key)) return;
    reported.add(key);
    sendMessage({ cmd: "REPORT_MEDIA", url, contentType, source, requestType });
  }

  function reportRuntime(
    runtimeType,
    contentType = "",
    source = "video-element",
    captureId = "",
  ) {
    sendMessage({
      cmd: "REPORT_RUNTIME",
      runtimeType,
      contentType,
      source,
      captureId,
    });
  }

  function injectPageScript(fileName) {
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = api.runtime.getURL(fileName);
      script.addEventListener(
        "load",
        () => {
          script.remove();
          resolve();
        },
        { once: true },
      );
      script.addEventListener(
        "error",
        () => {
          script.remove();
          reject(new Error(`${fileName} 주입 실패`));
        },
        { once: true },
      );
      (document.head || document.documentElement)?.append(script);
    });
  }

  function injectFallbackPageDetector() {
    const injectAll = async () => {
      await injectPageScript("vendor/mp4box-browser.min.js");
      await injectPageScript("mse-muxer.js");
      await injectPageScript("page-detector.js");
    };
    const parent = document.head || document.documentElement;
    if (parent) {
      injectAll().catch(() => {});
      return;
    }
    document.addEventListener(
      "DOMContentLoaded",
      () => injectAll().catch(() => {}),
      { once: true },
    );
  }

  async function requestPageDetector() {
    try {
      await api.runtime.sendMessage({
        cmd: "INSTALL_PAGE_DETECTOR",
      });
    } catch {
      // The web-accessible script fallback below may still succeed.
    }
    injectFallbackPageDetector();
  }

  function scanVideos(root = document) {
    const videos = [];
    if (root instanceof HTMLVideoElement) videos.push(root);
    root.querySelectorAll?.("video").forEach((video) => videos.push(video));

    videos.forEach((video) => {
      report(video.currentSrc || video.src, {
        contentType: video.getAttribute("type") || "",
        source: "video-element",
        requestType: "media",
        force: true,
      });

      try {
        if (video.srcObject instanceof MediaStream) {
          reportRuntime("webrtc");
        }
      } catch {
        // Some pages expose a srcObject getter that may throw.
      }
    });

    const sources = [];
    if (root instanceof HTMLSourceElement) sources.push(root);
    root
      .querySelectorAll?.("video source")
      .forEach((source) => sources.push(source));
    sources.forEach((source) => {
      report(source.src, {
        contentType: source.type,
        source: "source-element",
        requestType: "media",
        force: true,
      });
    });
    speedController.reinforce(root);
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.data?.channel !== channel) return;

    if (event.data.type === "MEDIA_CANDIDATE") {
      report(event.data.payload?.url, {
        contentType: event.data.payload?.contentType,
        source: event.data.payload?.source,
      });
    }
    if (event.data.type === "MEDIA_RUNTIME") {
      reportRuntime(
        event.data.payload?.runtimeType,
        event.data.payload?.contentType,
        event.data.payload?.source,
        event.data.payload?.captureId,
      );
    }
    if (event.data.type === "MEDIA_CAPTURE_RESULT") {
      const request = captureRequests.get(event.data.requestId);
      if (!request) return;
      window.clearTimeout(request.timeoutId);
      captureRequests.delete(event.data.requestId);
      request.resolve(event.data.result);
    }
    if (event.data.type === "MEDIA_CAPTURE_PROGRESS") {
      const progress = event.data.payload;
      sendMessage({
        cmd: "REPORT_CAPTURE_PROGRESS",
        ...progress,
      });
      if (
        progress?.captureComplete ||
        progress?.captureTruncated ||
        progress?.captureEncrypted
      ) {
        speedController.finish(progress.captureId);
      }
    }
    if (event.data.type === "DETECTOR_READY") {
      sendMessage({ cmd: "REPORT_DETECTOR_READY" });
    }
  });

  function requestPageCapture(captureId, operation = "prepare", details = {}) {
    captureRequestSequence += 1;
    const requestId = `capture-${Date.now().toString(36)}-${captureRequestSequence.toString(36)}`;
    return new Promise((resolve) => {
      const timeoutId = window.setTimeout(() => {
        captureRequests.delete(requestId);
        resolve({
          ok: false,
          error: "페이지 캡처 응답이 없습니다. 원본 페이지를 새로고침하세요.",
        });
      }, 120000);
      captureRequests.set(requestId, { resolve, timeoutId });
      window.postMessage(
        {
          channel,
          type: "MEDIA_CAPTURE_REQUEST",
          requestId,
          captureId,
          operation,
          ...details,
        },
        "*",
      );
    });
  }

  api.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.cmd === "PREPARE_MEDIA_CAPTURE") {
      requestPageCapture(message.captureId, "prepare")
        .then((result) => sendResponse(result))
        .catch((error) => sendResponse({ ok: false, error: error.message }));
      return true;
    }
    if (message?.cmd === "READ_MEDIA_CAPTURE_CHUNK") {
      requestPageCapture(message.captureId, "read", {
        offset: message.offset,
        length: message.length,
      })
        .then((result) => sendResponse(result))
        .catch((error) => sendResponse({ ok: false, error: error.message }));
      return true;
    }
    if (message?.cmd === "SET_CAPTURE_PLAYBACK_RATE") {
      sendResponse(
        speedController.start(message.captureId, message.playbackRate),
      );
      return false;
    }
    return false;
  });

  requestPageDetector();

  try {
    new PerformanceObserver((list) => {
      list.getEntries().forEach((entry) => {
        report(entry.name, {
          source: "performance",
          requestType: entry.initiatorType,
          force: entry.initiatorType === "video",
        });
      });
    }).observe({ type: "resource", buffered: true });
  } catch {
    // DOM and webRequest detection remain active when resource timing is unavailable.
  }

  new MutationObserver((mutations) => {
    mutations.forEach((mutation) => {
      if (mutation.type === "attributes") scanVideos(mutation.target);
      mutation.addedNodes.forEach((node) => {
        if (node instanceof Element) scanVideos(node);
      });
    });
  }).observe(document, {
    attributes: true,
    attributeFilter: ["src"],
    childList: true,
    subtree: true,
  });

  Object.defineProperty(globalThis, installationMarker, {
    configurable: true,
    value: { scan: () => scanVideos() },
  });
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => scanVideos());
  } else {
    scanVideos();
  }
  document.addEventListener("play", (event) => scanVideos(event.target), true);
  document.addEventListener(
    "loadedmetadata",
    (event) => scanVideos(event.target),
    true,
  );
})();
