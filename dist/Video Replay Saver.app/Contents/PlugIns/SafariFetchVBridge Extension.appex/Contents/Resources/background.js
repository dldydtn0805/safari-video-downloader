const api = globalThis.browser ?? globalThis.chrome;
const MAX_MEDIA_ITEMS_PER_TAB = 200;
const PLAYBACK_SESSION_TTL_MS = 60 * 60 * 1000;
const CAPTURE_TRANSFER_CHUNK_BYTES = 512 * 1024;
const tabQueues = new Map();

const HLS_CONTENT_TYPES = new Set([
  "application/vnd.apple.mpegurl",
  "application/x-mpegurl",
  "audio/mpegurl",
  "audio/x-mpegurl",
]);
const DASH_CONTENT_TYPES = new Set(["application/dash+xml"]);
const DIRECT_VIDEO_EXTENSIONS = new Map([
  ["mp4", "MP4"],
  ["m4v", "M4V"],
  ["mov", "MOV"],
  ["webm", "WEBM"],
  ["ogv", "OGV"],
  ["mkv", "MKV"],
  ["avi", "AVI"],
]);
const SEGMENT_EXTENSION_PATTERN = /\.(?:ts|m4s|cmfv|cmfa|aac)(?:$|[?#&])/i;
const SEGMENT_PATH_PATTERN =
  /\/(?:segment|segments|seg|chunk|fragment|frag|part)(?:[/_-]|\d)/i;

function storageKey(tabId) {
  return `mediaByTab-${tabId}`;
}

function detectorStatusKey(tabId) {
  return `detectorStatusByTab-${tabId}`;
}

function playbackSessionKey(sessionId) {
  return `playbackSession-${sessionId}`;
}

function isPlaybackItemSupported(item) {
  if (!item) return false;
  if (item.kind === "direct") return true;
  if (item.kind === "manifest" && item.format === "HLS") return true;
  return (
    item.kind === "runtime" &&
    Boolean(item.replayable) &&
    Boolean(item.captureId) &&
    Boolean(item.captureComplete) &&
    !item.captureTruncated &&
    !item.captureEncrypted
  );
}

function normalizeCaptureChunkRequest(offset, length) {
  const normalizedOffset = Number(offset);
  const normalizedLength = Number(length);
  if (
    !Number.isSafeInteger(normalizedOffset) ||
    normalizedOffset < 0 ||
    !Number.isSafeInteger(normalizedLength) ||
    normalizedLength <= 0 ||
    normalizedLength > CAPTURE_TRANSFER_CHUNK_BYTES
  ) {
    return null;
  }
  return { offset: normalizedOffset, length: normalizedLength };
}

function normalizeContentType(contentType = "") {
  return contentType.split(";", 1)[0].trim().toLowerCase();
}

function decodedUrl(url) {
  try {
    return decodeURIComponent(url);
  } catch {
    return url;
  }
}

function extensionFromUrl(url) {
  const value = decodedUrl(url).toLowerCase();
  const match = value.match(
    /\.(m3u8?|mpd|mp4|m4v|mov|webm|ogv|mkv|avi)(?:$|[?#&])/i,
  );
  return match?.[1]?.toLowerCase() ?? null;
}

function isLikelySegmentUrl(url) {
  const value = decodedUrl(url);
  return (
    SEGMENT_EXTENSION_PATTERN.test(value) || SEGMENT_PATH_PATTERN.test(value)
  );
}

function classifyMedia(url, contentType = "", requestType = "") {
  if (!url || !/^https?:/i.test(url)) return null;

  const normalizedContentType = normalizeContentType(contentType);
  const extension = extensionFromUrl(url);

  if (extension === "m3u8" || extension === "m3u") {
    return { format: "HLS", kind: "manifest", reusable: true };
  }
  if (extension === "mpd") {
    return { format: "DASH", kind: "manifest", reusable: true };
  }
  if (DIRECT_VIDEO_EXTENSIONS.has(extension)) {
    return {
      format: DIRECT_VIDEO_EXTENSIONS.get(extension),
      kind: "direct",
      reusable: true,
    };
  }

  if (isLikelySegmentUrl(url)) return null;

  if (HLS_CONTENT_TYPES.has(normalizedContentType)) {
    return { format: "HLS", kind: "manifest", reusable: true };
  }
  if (DASH_CONTENT_TYPES.has(normalizedContentType)) {
    return { format: "DASH", kind: "manifest", reusable: true };
  }
  if (
    normalizedContentType.startsWith("video/") &&
    normalizedContentType !== "video/mp2t" &&
    normalizedContentType !== "video/iso.segment"
  ) {
    const subtype = normalizedContentType.split("/", 2)[1];
    return {
      format: subtype ? subtype.toUpperCase() : "VIDEO",
      kind: "direct",
      reusable: true,
    };
  }
  if (normalizedContentType === "application/mp4") {
    return { format: "MP4", kind: "direct", reusable: true };
  }
  if (requestType === "media") {
    return { format: "MEDIA", kind: "direct", reusable: true };
  }

  return null;
}

function fileName(url, fallback) {
  let encodedName;
  try {
    encodedName = new URL(url).pathname.split("/").pop();
  } catch {
    return fallback;
  }
  if (!encodedName) return fallback;

  try {
    return decodeURIComponent(encodedName);
  } catch {
    return encodedName;
  }
}

function headerValue(headers = [], name) {
  const header = headers.find(
    (candidate) => candidate.name?.toLowerCase() === name.toLowerCase(),
  );
  return header?.value ?? "";
}

function setBadge(tabId, items) {
  const count = Object.keys(items).length;
  return api.action?.setBadgeText?.({
    tabId,
    text: count ? String(count) : "",
  });
}

function makeRuntimeItem(
  runtimeType,
  contentType,
  source,
  captureId = "",
  frameId = 0,
) {
  const runtimeItems = {
    blob: {
      format: "BLOB",
      name: "페이지 내부 Blob 영상",
      description: captureId
        ? "페이지가 만든 영상 파일을 재생·저장할 수 있습니다."
        : "저장 가능한 Blob을 찾는 중입니다.",
    },
    mediasource: {
      format: "MSE",
      name: "MediaSource 스트림",
      description: captureId
        ? "페이지가 조립한 조각을 캡처하고 있습니다."
        : "저장하려면 확장 업데이트 후 페이지를 새로고침하세요.",
    },
    webrtc: {
      format: "WEBRTC",
      name: "WebRTC 실시간 스트림",
      description: "실시간 통신 영상은 파일로 저장할 수 없습니다.",
    },
    drm: {
      format: "DRM",
      name: "암호화된 미디어",
      description: "DRM 영상은 재생·저장 기능에서 제외됩니다.",
    },
  };
  const definition = runtimeItems[runtimeType];
  if (!definition) return null;

  return {
    id: `runtime:${runtimeType}:${frameId}`,
    url: null,
    contentType: normalizeContentType(contentType),
    source,
    captureId,
    frameId,
    kind: "runtime",
    reusable: false,
    replayable: Boolean(captureId) && runtimeType !== "drm",
    ...definition,
  };
}

function evictLowestPriorityItem(items, incomingKind) {
  if (Object.keys(items).length < MAX_MEDIA_ITEMS_PER_TAB) return true;

  const priority = { runtime: 0, direct: 1, manifest: 2 };
  const incomingPriority = priority[incomingKind] ?? 0;
  const candidates = Object.values(items)
    .filter((item) => (priority[item.kind] ?? 0) <= incomingPriority)
    .sort((a, b) => (a.detectedAt ?? "").localeCompare(b.detectedAt ?? ""));
  const itemToRemove = candidates[0];
  if (!itemToRemove) return false;
  delete items[itemToRemove.id];
  return true;
}

async function addMedia(tabId, candidate) {
  if (tabId == null || tabId < 0 || !candidate?.url) return false;
  const detected = classifyMedia(
    candidate.url,
    candidate.contentType,
    candidate.requestType,
  );
  if (!detected) return false;

  const key = storageKey(tabId);
  const stored = await api.storage.local.get(key);
  const items = stored[key] ?? {};
  const now = new Date().toISOString();
  const id = candidate.url;
  const existing = items[id];

  if (existing) {
    items[id] = {
      ...existing,
      contentType:
        existing.contentType || normalizeContentType(candidate.contentType),
      format: detected.format === "MEDIA" ? existing.format : detected.format,
      kind: detected.kind === "manifest" ? "manifest" : existing.kind,
      lastDetectedAt: now,
      hits: (existing.hits ?? 1) + 1,
    };
  } else {
    if (!evictLowestPriorityItem(items, detected.kind)) return false;
    items[id] = {
      id,
      url: candidate.url,
      name: fileName(candidate.url, `${detected.format.toLowerCase()}-stream`),
      contentType: normalizeContentType(candidate.contentType),
      source: candidate.source ?? "network",
      requestType: candidate.requestType ?? "",
      detectedAt: now,
      lastDetectedAt: now,
      hits: 1,
      ...detected,
    };
  }

  await api.storage.local.set({ [key]: items });
  await setBadge(tabId, items);
  return true;
}

async function addRuntimeMedia(tabId, candidate) {
  if (tabId == null || tabId < 0) return false;
  const runtimeItem = makeRuntimeItem(
    candidate.runtimeType,
    candidate.contentType,
    candidate.source,
    candidate.captureId,
    candidate.frameId,
  );
  if (!runtimeItem) return false;

  const key = storageKey(tabId);
  const stored = await api.storage.local.get(key);
  const items = stored[key] ?? {};
  const now = new Date().toISOString();
  const existing = items[runtimeItem.id];
  const mseId = `runtime:mediasource:${runtimeItem.frameId}`;
  const blobId = `runtime:blob:${runtimeItem.frameId}`;

  if (
    candidate.runtimeType === "blob" &&
    !candidate.captureId &&
    items[mseId]
  ) {
    return false;
  }
  if (
    candidate.runtimeType === "mediasource" &&
    items[blobId] &&
    !items[blobId].captureId
  ) {
    delete items[blobId];
  }

  if (!existing && !evictLowestPriorityItem(items, runtimeItem.kind))
    return false;
  items[runtimeItem.id] = {
    ...runtimeItem,
    captureId: runtimeItem.captureId || existing?.captureId || "",
    replayable: runtimeItem.replayable || existing?.replayable || false,
    detectedAt: existing?.detectedAt ?? now,
    lastDetectedAt: now,
    hits: (existing?.hits ?? 0) + 1,
  };
  await api.storage.local.set({ [key]: items });
  await setBadge(tabId, items);
  return true;
}

function normalizeCaptureProgress(candidate) {
  function nonNegativeNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) ? Math.max(0, number) : 0;
  }

  const rawPercent = Number(candidate.capturePercent);
  return {
    capturedBytes: Math.floor(nonNegativeNumber(candidate.capturedBytes)),
    capturedSeconds: nonNegativeNumber(candidate.capturedSeconds),
    totalSeconds: nonNegativeNumber(candidate.totalSeconds),
    capturePercent:
      candidate.capturePercent == null || !Number.isFinite(rawPercent)
        ? null
        : Math.min(100, Math.max(0, rawPercent)),
    captureComplete: Boolean(candidate.captureComplete),
    captureTruncated: Boolean(candidate.captureTruncated),
    captureEncrypted: Boolean(candidate.captureEncrypted),
    sourceBufferCount: Math.floor(
      nonNegativeNumber(candidate.sourceBufferCount),
    ),
  };
}

async function updateCaptureProgress(tabId, candidate) {
  if (
    tabId == null ||
    tabId < 0 ||
    !candidate.captureId ||
    !["blob", "mediasource"].includes(candidate.runtimeType)
  ) {
    return false;
  }

  const key = storageKey(tabId);
  const stored = await api.storage.local.get(key);
  const items = stored[key] ?? {};
  const id = `runtime:${candidate.runtimeType}:${candidate.frameId ?? 0}`;
  const existing = items[id];
  if (!existing || existing.captureId !== candidate.captureId) return false;

  const progress = normalizeCaptureProgress(candidate);
  items[id] = {
    ...existing,
    ...progress,
    capturedBytes: Math.max(
      existing.capturedBytes ?? 0,
      progress.capturedBytes,
    ),
    capturedSeconds: Math.max(
      existing.capturedSeconds ?? 0,
      progress.capturedSeconds,
    ),
    totalSeconds: progress.totalSeconds || existing.totalSeconds || 0,
    capturePercent: progress.capturePercent ?? existing.capturePercent ?? null,
    captureComplete: existing.captureComplete || progress.captureComplete,
    captureTruncated: existing.captureTruncated || progress.captureTruncated,
    captureEncrypted: existing.captureEncrypted || progress.captureEncrypted,
    sourceBufferCount: Math.max(
      existing.sourceBufferCount ?? 0,
      progress.sourceBufferCount,
    ),
    lastProgressAt: new Date().toISOString(),
  };
  await api.storage.local.set({ [key]: items });
  return true;
}

async function updateCaptureSpeed(tabId, candidate) {
  if (
    tabId == null ||
    tabId < 0 ||
    !candidate.captureId ||
    candidate.runtimeType !== "mediasource"
  ) {
    return false;
  }

  const key = storageKey(tabId);
  const stored = await api.storage.local.get(key);
  const items = stored[key] ?? {};
  const id = `runtime:mediasource:${candidate.frameId ?? 0}`;
  const existing = items[id];
  if (!existing || existing.captureId !== candidate.captureId) return false;

  const requestedRate = Number(candidate.playbackRate);
  items[id] = {
    ...existing,
    capturePlaybackRate:
      candidate.active && Number.isFinite(requestedRate)
        ? Math.min(16, Math.max(1, requestedRate))
        : 1,
    captureSpeedActive: Boolean(candidate.active),
  };
  await api.storage.local.set({ [key]: items });
  return true;
}

function randomSessionId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

async function createPlaybackSession(tabId, itemId) {
  const allStored = await api.storage.local.get(null);
  const expiredSessionKeys = Object.entries(allStored)
    .filter(
      ([key, value]) =>
        key.startsWith("playbackSession-") &&
        (!value?.expiresAt || value.expiresAt < Date.now()),
    )
    .map(([key]) => key);
  if (expiredSessionKeys.length) {
    await api.storage.local.remove(expiredSessionKeys);
  }

  const key = storageKey(tabId);
  const stored = await api.storage.local.get(key);
  const item = stored[key]?.[itemId];
  if (!item) throw new Error("선택한 영상 정보를 찾지 못했습니다.");
  if (!isPlaybackItemSupported(item)) {
    throw new Error("이 형식은 아직 재생·저장 페이지에서 지원하지 않습니다.");
  }

  const sessionId = randomSessionId();
  const session = {
    item,
    sourceTabId: tabId,
    createdAt: Date.now(),
    expiresAt: Date.now() + PLAYBACK_SESSION_TTL_MS,
  };
  await api.storage.local.set({ [playbackSessionKey(sessionId)]: session });
  return sessionId;
}

async function getPlaybackSession(sessionId) {
  const key = playbackSessionKey(sessionId);
  const stored = await api.storage.local.get(key);
  const session = stored[key];
  if (!session || session.expiresAt < Date.now()) {
    await api.storage.local.remove(key);
    return null;
  }
  return session;
}

async function sendCaptureTransferMessage(sessionId, command, details = {}) {
  const session = await getPlaybackSession(sessionId);
  if (!session) {
    throw new Error("재생 세션이 만료되었습니다. 다시 선택하세요.");
  }
  if (session.item?.kind !== "runtime" || !session.item.captureId) {
    throw new Error("캡처 재생 세션이 아닙니다.");
  }

  let response;
  try {
    response = await api.tabs.sendMessage(
      session.sourceTabId,
      {
        cmd: command,
        captureId: session.item.captureId,
        ...details,
      },
      { frameId: session.item.frameId ?? 0 },
    );
  } catch {
    throw new Error(
      "원본 영상 탭과 연결할 수 없습니다. 원본 탭을 닫지 말고 새로고침 후 다시 캡처하세요.",
    );
  }
  if (!response?.ok) {
    throw new Error(response?.error || "캡처 영상을 전송하지 못했습니다.");
  }
  return response;
}

async function ensureTabDetector(tabId) {
  if (tabId == null || tabId < 0 || !api.scripting?.executeScript) {
    throw new Error("현재 탭에 감지기를 실행할 수 없습니다.");
  }
  try {
    await api.scripting.executeScript({
      target: { tabId },
      files: ["capture-speed.js", "media-detector.js"],
    });
  } catch {
    throw new Error(
      "현재 사이트 접근이 허용되지 않았습니다. Safari 확장 메뉴에서 이 웹사이트 접근을 허용하세요.",
    );
  }
  return true;
}

function enqueue(tabId, operation) {
  const previous = tabQueues.get(tabId) ?? Promise.resolve();
  const next = previous
    .catch(() => {})
    .then(operation)
    .finally(() => {
      if (tabQueues.get(tabId) === next) tabQueues.delete(tabId);
    });
  tabQueues.set(tabId, next);
  return next;
}

api?.webRequest?.onBeforeRequest?.addListener(
  (details) => {
    enqueue(details.tabId, () =>
      addMedia(details.tabId, {
        url: details.url,
        requestType: details.type,
        source: "network",
      }),
    ).catch(() => {});
  },
  {
    urls: ["http://*/*", "https://*/*"],
    types: ["media", "xmlhttprequest", "other"],
  },
);

api?.webRequest?.onHeadersReceived?.addListener(
  (details) => {
    const contentType = headerValue(details.responseHeaders, "content-type");
    if (!contentType) return;
    enqueue(details.tabId, () =>
      addMedia(details.tabId, {
        url: details.url,
        contentType,
        requestType: details.type,
        source: "response-header",
      }),
    ).catch(() => {});
  },
  {
    urls: ["http://*/*", "https://*/*"],
    types: ["media", "xmlhttprequest", "other"],
  },
);

api?.tabs?.onRemoved?.addListener((tabId) => {
  tabQueues.delete(tabId);
  api.storage.local.remove([storageKey(tabId), detectorStatusKey(tabId)]);
});
api?.tabs?.onUpdated?.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "loading") {
    api.storage.local.remove([storageKey(tabId), detectorStatusKey(tabId)]);
    api.action?.setBadgeText?.({ tabId, text: "" });
  }
});

api?.runtime?.onMessage?.addListener((message, sender, sendResponse) => {
  if (message?.cmd === "INSTALL_PAGE_DETECTOR") {
    if (!api.scripting?.executeScript || sender.tab?.id == null) {
      sendResponse?.({
        ok: false,
        error: "페이지 감지 스크립트를 실행할 수 없습니다.",
      });
      return false;
    }

    const frameId = sender.frameId ?? 0;
    api.scripting
      .executeScript({
        target: { tabId: sender.tab.id, frameIds: [frameId] },
        world: "MAIN",
        files: [
          "vendor/mp4box-browser.min.js",
          "mse-muxer.js",
          "page-detector.js",
        ],
      })
      .then(() => sendResponse({ ok: true }))
      .catch(async (error) => {
        await api.storage.local.set({
          [detectorStatusKey(sender.tab.id)]: {
            ready: false,
            error: error.message,
            checkedAt: new Date().toISOString(),
          },
        });
        sendResponse({ ok: false, error: error.message });
      });
    return true;
  }

  if (message?.cmd === "REPORT_DETECTOR_READY") {
    if (sender.tab?.id != null) {
      api.storage.local.set({
        [detectorStatusKey(sender.tab.id)]: {
          ready: true,
          checkedAt: new Date().toISOString(),
        },
      });
    }
    sendResponse?.({ ok: true });
    return false;
  }

  if (message?.cmd === "REPORT_MEDIA") {
    enqueue(sender.tab?.id, () =>
      addMedia(sender.tab?.id, {
        url: message.url,
        contentType: message.contentType,
        requestType: message.requestType,
        source: message.source ?? "page",
      }),
    ).catch(() => {});
    sendResponse?.({ ok: true });
    return false;
  }

  if (message?.cmd === "REPORT_RUNTIME") {
    enqueue(sender.tab?.id, () =>
      addRuntimeMedia(sender.tab?.id, {
        runtimeType: message.runtimeType,
        contentType: message.contentType,
        source: message.source ?? "page",
        captureId: message.captureId ?? "",
        frameId: sender.frameId ?? 0,
      }),
    ).catch(() => {});
    sendResponse?.({ ok: true });
    return false;
  }

  if (message?.cmd === "REPORT_CAPTURE_PROGRESS") {
    enqueue(sender.tab?.id, () =>
      updateCaptureProgress(sender.tab?.id, {
        ...message,
        frameId: sender.frameId ?? 0,
      }),
    ).catch(() => {});
    sendResponse?.({ ok: true });
    return false;
  }

  if (message?.cmd === "REPORT_CAPTURE_SPEED") {
    enqueue(sender.tab?.id, () =>
      updateCaptureSpeed(sender.tab?.id, {
        ...message,
        frameId: sender.frameId ?? 0,
      }),
    ).catch(() => {});
    sendResponse?.({ ok: true });
    return false;
  }

  if (message?.cmd === "GET_MEDIA") {
    const key = storageKey(message.tabId);
    const detectorKey = detectorStatusKey(message.tabId);
    api.storage.local
      .get([key, detectorKey])
      .then((stored) => {
        sendResponse({
          items: Object.values(stored[key] ?? {}),
          detectorStatus: stored[detectorKey] ?? null,
        });
      })
      .catch((error) => sendResponse({ items: [], error: error.message }));
    return true;
  }

  if (message?.cmd === "ENSURE_TAB_DETECTOR") {
    ensureTabDetector(message.tabId)
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message?.cmd === "CREATE_PLAYBACK_SESSION") {
    createPlaybackSession(message.tabId, message.itemId)
      .then((sessionId) => sendResponse({ sessionId }))
      .catch((error) => sendResponse({ error: error.message }));
    return true;
  }

  if (message?.cmd === "GET_PLAYBACK_SESSION") {
    getPlaybackSession(message.sessionId)
      .then((session) => {
        if (!session) {
          sendResponse({
            error: "재생 세션이 만료되었습니다. 다시 선택하세요.",
          });
          return;
        }
        sendResponse({ item: session.item });
      })
      .catch((error) => sendResponse({ error: error.message }));
    return true;
  }

  if (message?.cmd === "PREPARE_CAPTURE_TRANSFER") {
    sendCaptureTransferMessage(message.sessionId, "PREPARE_MEDIA_CAPTURE")
      .then(sendResponse)
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message?.cmd === "READ_CAPTURE_TRANSFER_CHUNK") {
    const range = normalizeCaptureChunkRequest(message.offset, message.length);
    if (!range) {
      sendResponse({
        ok: false,
        error: "캡처 조각 요청 범위가 올바르지 않습니다.",
      });
      return false;
    }
    sendCaptureTransferMessage(
      message.sessionId,
      "READ_MEDIA_CAPTURE_CHUNK",
      range,
    )
      .then(sendResponse)
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  return false;
});

if (typeof module !== "undefined") {
  module.exports = {
    classifyMedia,
    extensionFromUrl,
    isLikelySegmentUrl,
    isPlaybackItemSupported,
    makeRuntimeItem,
    normalizeCaptureChunkRequest,
    normalizeContentType,
    normalizeCaptureProgress,
    playbackSessionKey,
    ensureTabDetector,
  };
}
