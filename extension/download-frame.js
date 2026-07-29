(function installDownloadFrame(globalScope) {
  const DOWNLOAD_REQUEST = "VIDEO_REPLAY_DOWNLOAD";
  const DOWNLOAD_RESULT = "VIDEO_REPLAY_DOWNLOAD_RESULT";

  function normalizedFileName(value) {
    const normalized = String(value ?? "")
      // eslint-disable-next-line no-control-regex
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
      .trim()
      .slice(0, 180);
    return normalized || "video.mp4";
  }

  function isValidDownloadMessage(message) {
    return (
      message?.type === DOWNLOAD_REQUEST &&
      typeof message.requestId === "string" &&
      message.requestId.length > 0 &&
      typeof message.url === "string" &&
      message.url.startsWith("blob:") &&
      typeof message.fileName === "string"
    );
  }

  function triggerDownload(documentRef, message, schedule = setTimeout) {
    if (!isValidDownloadMessage(message)) {
      throw new Error("저장할 영상 주소가 올바르지 않습니다.");
    }

    const link = documentRef.createElement("a");
    link.href = message.url;
    link.download = normalizedFileName(message.fileName);
    link.hidden = true;
    documentRef.body.append(link);
    link.click();
    schedule(() => link.remove(), 60_000);
    return link.download;
  }

  function sendResult(target, requestId, ok, error = "") {
    target?.postMessage?.(
      {
        type: DOWNLOAD_RESULT,
        requestId,
        ok,
        error,
      },
      "*",
    );
  }

  function handleMessage(event) {
    if (event.source !== globalScope.parent) return;
    const requestId = event.data?.requestId ?? "";
    try {
      triggerDownload(globalScope.document, event.data);
      sendResult(event.source, requestId, true);
    } catch (error) {
      sendResult(event.source, requestId, false, error.message);
    }
  }

  globalScope?.addEventListener?.("message", handleMessage);

  if (typeof module !== "undefined") {
    module.exports = {
      DOWNLOAD_REQUEST,
      DOWNLOAD_RESULT,
      isValidDownloadMessage,
      normalizedFileName,
      triggerDownload,
    };
  }
})(typeof window === "undefined" ? null : window);
