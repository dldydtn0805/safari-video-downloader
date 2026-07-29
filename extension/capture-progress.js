(function exposeCaptureProgress(root, factory) {
  const api = factory();
  root.CaptureProgress = api;
  if (typeof module !== "undefined") module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function progress() {
  function formatBytes(value = 0) {
    const bytes = Math.max(0, Number(value) || 0);
    if (bytes < 1024) return `${bytes} B`;
    const units = ["KB", "MB", "GB"];
    let size = bytes;
    let unit = "B";
    for (const candidate of units) {
      size /= 1024;
      unit = candidate;
      if (size < 1024) break;
    }
    return `${size.toFixed(size >= 100 ? 0 : 1)} ${unit}`;
  }

  function formatDuration(value = 0) {
    const totalSeconds = Math.max(0, Math.floor(Number(value) || 0));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    if (hours) {
      return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
    }
    return `${minutes}:${String(seconds).padStart(2, "0")}`;
  }

  function normalizedPercent(item) {
    if (item.captureComplete) return 100;
    if (item.capturePercent != null) {
      const explicitPercent = Number(item.capturePercent);
      if (Number.isFinite(explicitPercent)) {
        return Math.min(99.9, Math.max(0, explicitPercent));
      }
    }
    const capturedSeconds = Number(item.capturedSeconds);
    const totalSeconds = Number(item.totalSeconds);
    if (
      Number.isFinite(capturedSeconds) &&
      Number.isFinite(totalSeconds) &&
      totalSeconds > 0
    ) {
      return Math.min(
        99.9,
        Math.max(0, (capturedSeconds / totalSeconds) * 100),
      );
    }
    return null;
  }

  function captureProgressView(item) {
    if (item.kind !== "runtime" || !item.captureId) return null;

    const capturedBytes = Number(item.capturedBytes) || 0;
    const capturedSeconds = Number(item.capturedSeconds) || 0;
    const totalSeconds = Number(item.totalSeconds) || 0;
    const percent = normalizedPercent(item);
    const size = formatBytes(capturedBytes);

    if (item.captureTruncated) {
      return {
        label: `캡처 중단 · 512MB 제한 초과`,
        percent: null,
        state: "error",
      };
    }
    if (item.captureEncrypted) {
      return {
        label: "캡처 제외 · DRM 암호화",
        percent: null,
        state: "error",
      };
    }
    if (item.captureComplete) {
      return {
        label: `캡처 완료 · ${size}`,
        percent: 100,
        state: "complete",
      };
    }
    if (percent !== null && totalSeconds > 0) {
      return {
        label: `캡처 ${Math.floor(percent)}% · ${formatDuration(capturedSeconds)} / ${formatDuration(totalSeconds)} · ${size}`,
        percent,
        state: "capturing",
      };
    }
    if (capturedSeconds > 0) {
      return {
        label: `캡처 중 · ${formatDuration(capturedSeconds)} · ${size} · 전체 길이 계산 중`,
        percent: null,
        state: "capturing",
      };
    }
    return {
      label: `캡처 준비 중 · ${size}`,
      percent: null,
      state: "capturing",
    };
  }

  return {
    captureProgressView,
    formatBytes,
    formatDuration,
    normalizedPercent,
  };
});
