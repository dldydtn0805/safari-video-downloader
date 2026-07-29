function installPageDetector() {
  const marker = "__videoLinkTrackerInstalled__";
  const channel = "video-link-tracker";
  const maxCaptureBytes = 512 * 1024 * 1024;
  const maxTransferChunkBytes = 512 * 1024;
  const captures = new Map();
  const mediaSourceCaptures = new WeakMap();
  const sourceBufferCaptures = new WeakMap();
  let captureSequence = 0;
  let encryptedMediaDetected = false;

  function postReady() {
    window.postMessage({ channel, type: "DETECTOR_READY" }, "*");
  }

  if (window[marker]) {
    postReady();
    return;
  }
  Object.defineProperty(window, marker, { value: true });

  const relevantUrlPattern =
    /\.(?:m3u8?|mpd|mp4|m4v|mov|webm|ogv|mkv|avi)(?:$|[?#&])/i;
  const relevantContentTypePattern =
    /^(?:video\/|application\/(?:vnd\.apple\.mpegurl|x-mpegurl|dash\+xml|mp4)|audio\/x?-?mpegurl)/i;

  function postCandidate(url, contentType, source) {
    if (!url) return;
    if (
      !relevantUrlPattern.test(url) &&
      !relevantContentTypePattern.test(contentType || "")
    )
      return;
    window.postMessage(
      {
        channel,
        type: "MEDIA_CANDIDATE",
        payload: { url, contentType: contentType || "", source },
      },
      "*",
    );
  }

  function postRuntime(runtimeType, contentType, source, metadata = {}) {
    window.postMessage(
      {
        channel,
        type: "MEDIA_RUNTIME",
        payload: {
          runtimeType,
          contentType: contentType || "",
          source,
          ...metadata,
        },
      },
      "*",
    );
  }

  function nextCaptureId(kind) {
    captureSequence += 1;
    return `${kind}-${Date.now().toString(36)}-${captureSequence.toString(36)}`;
  }

  function isMediaSourceObject(object) {
    const managedMediaSource = globalThis.ManagedMediaSource;
    return (
      (typeof MediaSource !== "undefined" && object instanceof MediaSource) ||
      (typeof managedMediaSource !== "undefined" &&
        object instanceof managedMediaSource)
    );
  }

  function ensureMediaSourceCapture(mediaSource) {
    const existing = mediaSourceCaptures.get(mediaSource);
    if (existing) return existing;

    const capture = {
      id: nextCaptureId("mse"),
      kind: "mediasource",
      mediaSource,
      sourceBuffers: [],
      byteLength: 0,
      truncated: false,
      encrypted: encryptedMediaDetected,
      preparedBlob: null,
      ended: mediaSource.readyState === "ended",
      lastProgressAt: 0,
      progressTimer: null,
    };
    mediaSource.addEventListener?.(
      "sourceended",
      () => {
        capture.ended = true;
        postCaptureProgress(capture, true);
      },
      { once: true },
    );
    captures.set(capture.id, capture);
    mediaSourceCaptures.set(mediaSource, capture);
    return capture;
  }

  function registerVideoBlob(blob) {
    const capture = {
      id: nextCaptureId("blob"),
      kind: "blob",
      blob,
      contentType: blob.type || "video/mp4",
      byteLength: blob.size,
      encrypted: encryptedMediaDetected,
      preparedBlob: null,
      ended: true,
      lastProgressAt: 0,
      progressTimer: null,
    };
    captures.set(capture.id, capture);
    return capture;
  }

  function copyBufferSource(value) {
    if (value instanceof ArrayBuffer) {
      return new Uint8Array(value.slice(0));
    }
    if (ArrayBuffer.isView(value)) {
      return new Uint8Array(
        value.buffer.slice(
          value.byteOffset,
          value.byteOffset + value.byteLength,
        ),
      );
    }
    return null;
  }

  function captureAppendedBytes(sourceBuffer, value) {
    const state = sourceBufferCaptures.get(sourceBuffer);
    if (!state || state.capture.truncated) return;

    const bytes = copyBufferSource(value);
    if (!bytes) return;
    if (state.capture.byteLength + bytes.byteLength > maxCaptureBytes) {
      state.capture.truncated = true;
      state.chunks.length = 0;
      postCaptureProgress(state.capture, true);
      return;
    }

    state.chunks.push(bytes);
    state.byteLength += bytes.byteLength;
    state.capture.byteLength += bytes.byteLength;
    postCaptureProgress(state.capture, state.capture.ended);
  }

  function sourceBufferDuration(state) {
    try {
      const ranges = state.sourceBuffer.buffered;
      const observedRanges = [...state.capturedRanges];
      for (let index = 0; index < ranges.length; index += 1) {
        observedRanges.push([ranges.start(index), ranges.end(index)]);
      }
      observedRanges.sort((left, right) => left[0] - right[0]);
      const mergedRanges = [];
      observedRanges.forEach(([start, end]) => {
        const last = mergedRanges.at(-1);
        if (last && start <= last[1] + 0.05) {
          last[1] = Math.max(last[1], end);
        } else {
          mergedRanges.push([start, end]);
        }
      });
      state.capturedRanges = mergedRanges;
      state.capturedSeconds = mergedRanges.reduce(
        (total, [start, end]) => total + Math.max(0, end - start),
        0,
      );
    } catch {
      // A SourceBuffer may temporarily reject buffered range reads.
    }
    return state.capturedSeconds;
  }

  function captureProgressPayload(capture) {
    const capturedSeconds = capture.sourceBuffers?.length
      ? Math.max(...capture.sourceBuffers.map(sourceBufferDuration))
      : 0;
    let totalSeconds = 0;
    try {
      const duration = Number(capture.mediaSource?.duration);
      if (Number.isFinite(duration) && duration > 0) totalSeconds = duration;
    } catch {
      // Some MediaSource implementations expose duration only after metadata.
    }

    const complete =
      capture.ended || capture.mediaSource?.readyState === "ended";
    const capturePercent = complete
      ? 100
      : totalSeconds > 0
        ? Math.min(99.9, (capturedSeconds / totalSeconds) * 100)
        : null;
    return {
      runtimeType: capture.kind,
      captureId: capture.id,
      capturedBytes: capture.byteLength,
      capturedSeconds: Math.round(capturedSeconds * 10) / 10,
      totalSeconds: Math.round(totalSeconds * 10) / 10,
      capturePercent:
        capturePercent === null ? null : Math.round(capturePercent * 10) / 10,
      captureComplete: complete,
      captureTruncated: capture.truncated || false,
      captureEncrypted: capture.encrypted || false,
      sourceBufferCount: capture.sourceBuffers?.length ?? 0,
    };
  }

  function sendCaptureProgress(capture) {
    capture.lastProgressAt = Date.now();
    window.postMessage(
      {
        channel,
        type: "MEDIA_CAPTURE_PROGRESS",
        payload: captureProgressPayload(capture),
      },
      "*",
    );
  }

  function postCaptureProgress(capture, immediate = false) {
    const throttleMs = 250;
    const remaining = throttleMs - (Date.now() - capture.lastProgressAt);
    if (immediate || remaining <= 0) {
      if (capture.progressTimer) {
        clearTimeout(capture.progressTimer);
        capture.progressTimer = null;
      }
      sendCaptureProgress(capture);
      return;
    }
    if (capture.progressTimer) return;
    capture.progressTimer = setTimeout(() => {
      capture.progressTimer = null;
      sendCaptureProgress(capture);
    }, remaining);
  }

  function capturedFileName(contentType) {
    return contentType.startsWith("video/webm")
      ? "captured-video.webm"
      : "captured-video.mp4";
  }

  function bytesToBase64(bytes) {
    let binary = "";
    const batchSize = 32 * 1024;
    for (let offset = 0; offset < bytes.byteLength; offset += batchSize) {
      binary += String.fromCharCode(
        ...bytes.subarray(offset, offset + batchSize),
      );
    }
    return btoa(binary);
  }

  function prepareCapture(captureId) {
    const capture = captures.get(captureId);
    if (!capture) {
      return {
        ok: false,
        error: "캡처 세션을 찾지 못했습니다. 원본 페이지를 새로고침하세요.",
      };
    }
    if (capture.encrypted || encryptedMediaDetected) {
      return {
        ok: false,
        error: "DRM으로 암호화된 영상은 저장할 수 없습니다.",
      };
    }
    if (capture.truncated || capture.byteLength > maxCaptureBytes) {
      return {
        ok: false,
        error: "캡처 영상이 512MB 제한을 초과했습니다.",
      };
    }

    let mediaBlob;
    let contentType;
    if (capture.kind === "blob") {
      mediaBlob = capture.blob;
      contentType = capture.contentType;
    } else {
      if (!capture.ended && capture.mediaSource.readyState !== "ended") {
        return {
          ok: false,
          error:
            "아직 영상 조립이 끝나지 않았습니다. 원본 영상을 끝까지 재생한 뒤 다시 시도하세요.",
        };
      }
      if (!capture.sourceBuffers.length) {
        return {
          ok: false,
          error: "캡처된 영상 조각이 없습니다. 원본 페이지를 새로고침하세요.",
        };
      }

      if (capture.sourceBuffers.length === 1) {
        const sourceBuffer = capture.sourceBuffers[0];
        contentType = sourceBuffer.contentType.split(";", 1)[0].toLowerCase();
        if (!["video/mp4", "video/webm"].includes(contentType)) {
          return {
            ok: false,
            error: `지원하지 않는 MSE 형식입니다: ${contentType || "unknown"}`,
          };
        }
        if (!sourceBuffer.chunks.length) {
          return {
            ok: false,
            error: "캡처된 영상 조각이 없습니다. 원본 페이지를 새로고침하세요.",
          };
        }
        if (contentType === "video/mp4") {
          const muxer = globalThis.VideoReplayMseMuxer;
          if (!muxer?.normalizeSingleMp4Buffer) {
            return {
              ok: false,
              error: "MP4 타임라인 보정 모듈을 불러오지 못했습니다.",
            };
          }
          try {
            const bytes = muxer.normalizeSingleMp4Buffer({
              chunks: sourceBuffer.chunks,
              contentType: sourceBuffer.contentType,
            });
            mediaBlob = new Blob([bytes], { type: contentType });
          } catch (error) {
            return {
              ok: false,
              error: `MP4 타임라인 보정 오류: ${error.message}`,
            };
          }
        } else {
          mediaBlob = new Blob(sourceBuffer.chunks, { type: contentType });
        }
      } else {
        try {
          const muxer = globalThis.VideoReplayMseMuxer;
          if (!muxer?.muxSeparatedMp4Buffers) {
            throw new Error("MP4 병합 모듈을 불러오지 못했습니다.");
          }
          const bytes = muxer.muxSeparatedMp4Buffers(
            capture.sourceBuffers.map((sourceBuffer) => ({
              chunks: sourceBuffer.chunks,
              contentType: sourceBuffer.contentType,
            })),
          );
          contentType = "video/mp4";
          mediaBlob = new Blob([bytes], { type: contentType });
        } catch (error) {
          return {
            ok: false,
            error: `분리형 MSE 병합 오류: ${error.message}`,
          };
        }
      }
    }

    const fileName = capturedFileName(contentType);
    capture.preparedBlob = mediaBlob;
    return {
      ok: true,
      captureId,
      byteLength: mediaBlob.size,
      contentType,
      fileName,
    };
  }

  async function readCaptureChunk(captureId, requestedOffset, requestedLength) {
    const capture = captures.get(captureId);
    if (!capture?.preparedBlob) {
      return {
        ok: false,
        error: "캡처 영상을 먼저 준비해야 합니다.",
      };
    }

    const offset = Number(requestedOffset);
    const length = Number(requestedLength);
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isSafeInteger(length) ||
      length <= 0 ||
      length > maxTransferChunkBytes
    ) {
      return {
        ok: false,
        error: "캡처 조각 요청 범위가 올바르지 않습니다.",
      };
    }

    const blob = capture.preparedBlob;
    if (offset >= blob.size) {
      return {
        ok: true,
        offset,
        byteLength: 0,
        data: "",
        done: true,
      };
    }

    const end = Math.min(blob.size, offset + length);
    const bytes = new Uint8Array(await blob.slice(offset, end).arrayBuffer());
    return {
      ok: true,
      offset,
      byteLength: bytes.byteLength,
      data: bytesToBase64(bytes),
      done: end >= blob.size,
    };
  }

  const originalFetch = window.fetch;
  if (typeof originalFetch === "function") {
    window.fetch = async function (...args) {
      const response = await originalFetch.apply(this, args);
      try {
        const requestUrl =
          response.url ||
          (typeof args[0] === "string" ? args[0] : args[0]?.url) ||
          "";
        postCandidate(
          requestUrl,
          response.headers?.get?.("content-type") || "",
          "page-fetch",
        );
      } catch {
        // The original page request must remain unaffected by detector failures.
      }
      return response;
    };
  }

  const xhrOpen = XMLHttpRequest.prototype.open;
  const xhrSend = XMLHttpRequest.prototype.send;
  const xhrUrl = Symbol("videoLinkTrackerUrl");

  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this[xhrUrl] = String(url);
    return xhrOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    this.addEventListener(
      "load",
      () => {
        try {
          postCandidate(
            this.responseURL || this[xhrUrl],
            this.getResponseHeader("content-type") || "",
            "page-xhr",
          );
        } catch {
          // The original XHR must remain unaffected by detector failures.
        }
      },
      { once: true },
    );
    return xhrSend.apply(this, args);
  };

  const originalCreateObjectURL = URL.createObjectURL;
  if (typeof originalCreateObjectURL === "function") {
    URL.createObjectURL = function (object) {
      const result = originalCreateObjectURL.call(this, object);
      try {
        if (isMediaSourceObject(object)) {
          const capture = ensureMediaSourceCapture(object);
          postRuntime("mediasource", "", "page-object-url", {
            captureId: capture.id,
          });
          postCaptureProgress(capture, true);
        } else if (
          typeof Blob !== "undefined" &&
          object instanceof Blob &&
          (object.type.startsWith("video/") ||
            object.type === "application/mp4")
        ) {
          const capture = registerVideoBlob(object);
          postRuntime("blob", object.type, "page-object-url", {
            captureId: capture.id,
          });
          postCaptureProgress(capture, true);
        }
      } catch {
        // The original object URL creation must remain unaffected.
      }
      return result;
    };
  }

  function patchMediaSource(constructor) {
    if (!constructor?.prototype?.addSourceBuffer) return;
    const originalAddSourceBuffer = constructor.prototype.addSourceBuffer;
    constructor.prototype.addSourceBuffer = function (contentType) {
      const sourceBuffer = originalAddSourceBuffer.call(this, contentType);
      const capture = ensureMediaSourceCapture(this);
      const sourceBufferState = {
        capture,
        sourceBuffer,
        contentType: contentType || "",
        chunks: [],
        byteLength: 0,
        capturedSeconds: 0,
        capturedRanges: [],
      };
      capture.sourceBuffers.push(sourceBufferState);
      sourceBufferCaptures.set(sourceBuffer, sourceBufferState);
      sourceBuffer.addEventListener?.("updateend", () => {
        postCaptureProgress(capture, capture.ended);
      });
      postRuntime("mediasource", contentType, "page-media-source", {
        captureId: capture.id,
      });
      postCaptureProgress(capture, true);
      return sourceBuffer;
    };
  }

  if (typeof MediaSource !== "undefined") patchMediaSource(MediaSource);
  if (
    typeof globalThis.ManagedMediaSource !== "undefined" &&
    globalThis.ManagedMediaSource !== globalThis.MediaSource
  ) {
    patchMediaSource(globalThis.ManagedMediaSource);
  }

  if (
    typeof SourceBuffer !== "undefined" &&
    SourceBuffer.prototype.appendBuffer
  ) {
    const originalAppendBuffer = SourceBuffer.prototype.appendBuffer;
    SourceBuffer.prototype.appendBuffer = function (value) {
      try {
        captureAppendedBytes(this, value);
      } catch {
        // Capturing must never interfere with the page's media pipeline.
      }
      return originalAppendBuffer.call(this, value);
    };
  }

  window.addEventListener("message", (event) => {
    if (
      event.source !== window ||
      event.data?.channel !== channel ||
      event.data?.type !== "MEDIA_CAPTURE_REQUEST"
    ) {
      return;
    }
    const respond = (result) => {
      window.postMessage(
        {
          channel,
          type: "MEDIA_CAPTURE_RESULT",
          requestId: event.data.requestId,
          result,
        },
        "*",
      );
    };

    if (event.data.operation === "read") {
      readCaptureChunk(
        event.data.captureId,
        event.data.offset,
        event.data.length,
      )
        .then(respond)
        .catch((error) =>
          respond({
            ok: false,
            error: `캡처 조각을 읽지 못했습니다: ${error.message}`,
          }),
        );
      return;
    }

    respond(prepareCapture(event.data.captureId));
  });

  if (typeof document !== "undefined") {
    document.addEventListener(
      "encrypted",
      () => {
        encryptedMediaDetected = true;
        captures.forEach((capture) => {
          capture.encrypted = true;
          postCaptureProgress(capture, true);
        });
        postRuntime("drm", "", "encrypted-media-event");
      },
      true,
    );
  }

  postReady();
}

if (typeof window !== "undefined") {
  installPageDetector();
}

if (typeof module !== "undefined") {
  module.exports = { installPageDetector };
}
