const api = globalThis.browser ?? globalThis.chrome;
const progressUi = globalThis.CaptureProgress;
const speedUi = globalThis.CaptureSpeed;
const statusElement = document.querySelector("#status");
const list = document.querySelector("#media-list");
const supportedDirectFormats = new Set(["MP4", "M4V", "MOV", "WEBM", "MEDIA"]);
let currentTabId = null;
let refreshTimer = null;
let isPreparing = false;

function privateBrowsingPermissionMessage() {
  return "개인정보 보호 창에서는 Safari 설정 > 확장 프로그램 > Video Replay Saver에서 ‘개인정보 보호 브라우징에서 허용’을 켠 뒤 페이지를 새로고침하세요.";
}

async function activeTab() {
  const [tab] = await api.tabs.query({ active: true, currentWindow: true });
  return tab;
}

function kindLabel(kind) {
  const labels = {
    manifest: "재생목록",
    direct: "직접 영상",
    runtime: "페이지 내부 스트림",
  };
  return labels[kind] ?? "동영상";
}

function actionFor(item) {
  if (item.kind === "direct" && supportedDirectFormats.has(item.format)) {
    return { enabled: true, label: "재생·저장", mode: "source" };
  }
  if (item.kind === "direct") {
    return { enabled: false, label: "형식 미지원", mode: "unsupported" };
  }
  if (item.kind === "manifest" && item.format === "HLS") {
    return { enabled: true, label: "재생·저장", mode: "source" };
  }
  if (item.kind === "manifest") {
    return { enabled: false, label: "준비 중", mode: "unsupported" };
  }
  if (item.kind === "runtime" && item.replayable && item.captureId) {
    if (item.captureEncrypted) {
      return { enabled: false, label: "DRM 제외", mode: "unsupported" };
    }
    if (item.captureTruncated) {
      return { enabled: false, label: "용량 초과", mode: "unsupported" };
    }
    if (!item.captureComplete) {
      const percent = progressUi.normalizedPercent(item);
      return {
        enabled: false,
        label: percent === null ? "캡처 중" : `캡처 ${Math.floor(percent)}%`,
        mode: "unsupported",
      };
    }
    return { enabled: true, label: "캡처 재생", mode: "capture" };
  }
  if (item.format === "MSE") {
    return { enabled: false, label: "새로고침 필요", mode: "unsupported" };
  }
  return { enabled: false, label: "재생 불가", mode: "unsupported" };
}

async function openSourcePlayer(tabId, item) {
  const session = await api.runtime.sendMessage({
    cmd: "CREATE_PLAYBACK_SESSION",
    tabId,
    itemId: item.id,
  });
  if (session?.error) throw new Error(session.error);
  if (!session?.sessionId) throw new Error("재생 세션을 만들지 못했습니다.");

  const query = new URLSearchParams({ session: session.sessionId });
  await api.tabs.create({
    url: api.runtime.getURL(`player.html?${query.toString()}`),
  });
}

async function openCapturedPlayer(tabId, item) {
  statusElement.textContent = "캡처 영상을 재생 페이지로 연결하고 있습니다…";
  await openSourcePlayer(tabId, item);
}

async function activateItem(tab, item, button, action) {
  isPreparing = true;
  button.disabled = true;
  button.textContent = "준비 중…";
  try {
    if (action.mode === "capture") {
      await openCapturedPlayer(tab.id, item);
    } else {
      await openSourcePlayer(tab.id, item);
    }
    window.close();
  } catch (error) {
    isPreparing = false;
    statusElement.textContent = `재생 준비 오류: ${error.message}`;
    button.disabled = false;
    button.textContent = action.label;
  }
}

async function setCaptureSpeed(tab, item, button, speedAction) {
  button.disabled = true;
  button.textContent = "적용 중…";
  try {
    const response = await api.tabs.sendMessage(
      tab.id,
      {
        cmd: "SET_CAPTURE_PLAYBACK_RATE",
        captureId: item.captureId,
        playbackRate: speedAction.playbackRate,
      },
      { frameId: item.frameId ?? 0 },
    );
    if (!response?.ok) {
      throw new Error(response?.error || "재생 배속을 변경하지 못했습니다.");
    }
    const boosted = response.active && response.playbackRate > 1;
    statusElement.textContent = boosted
      ? `${response.playbackRate}배속 캡처를 시작했습니다. 원본 페이지의 영상은 계속 순서대로 재생됩니다.`
      : "원본 영상의 재생 속도를 복원했습니다.";
    button.disabled = false;
    button.dataset.active = String(boosted);
    button.textContent = boosted ? "1배속 복원" : "16배속 캡처";
  } catch (error) {
    statusElement.textContent = `배속 변경 오류: ${error.message}`;
    button.disabled = false;
    button.textContent = speedAction.label;
  }
}

function appendCaptureProgress(details, item) {
  const view = progressUi.captureProgressView(item);
  if (!view) return;

  const container = document.createElement("div");
  const label = document.createElement("span");
  const bar = document.createElement("progress");
  container.className = "capture-progress";
  container.dataset.state = view.state;
  label.textContent = view.label;
  bar.max = 100;
  if (view.percent === null) {
    bar.removeAttribute("value");
  } else {
    bar.value = view.percent;
  }
  container.append(label, bar);
  details.append(container);
}

async function render() {
  if (!list.children.length) {
    statusElement.textContent = "동영상 소스를 찾는 중입니다…";
  }

  let tab;
  let response;
  let detectorFailure = "";
  try {
    tab = await activeTab();
    currentTabId = tab.id;
    const detector = await api.runtime.sendMessage({
      cmd: "ENSURE_TAB_DETECTOR",
      tabId: tab.id,
    });
    if (!detector?.ok) {
      detectorFailure = tab.incognito
        ? privateBrowsingPermissionMessage()
        : detector?.error || "현재 탭에 영상 감지기를 실행하지 못했습니다.";
      statusElement.textContent = detectorFailure;
    } else {
      await new Promise((resolve) => window.setTimeout(resolve, 250));
    }
    response = await api.runtime.sendMessage({
      cmd: "GET_MEDIA",
      tabId: tab.id,
    });
  } catch (error) {
    statusElement.textContent = `확장 프로그램 통신 오류: ${error.message}`;
    return;
  }

  if (response?.error) {
    statusElement.textContent = `미디어 목록 오류: ${response.error}`;
    return;
  }

  const items = response?.items ?? [];
  list.replaceChildren();
  if (!items.length) {
    if (detectorFailure) return;
    if (tab.incognito && !response?.detectorStatus?.ready) {
      statusElement.textContent = privateBrowsingPermissionMessage();
    } else if (response?.detectorStatus?.ready === false) {
      statusElement.textContent =
        "페이지 감지기를 시작하지 못했습니다. 확장 접근을 허용한 뒤 페이지를 새로고침하세요.";
    } else if (response?.detectorStatus?.ready) {
      statusElement.textContent =
        "감지기는 정상입니다. 영상을 재생한 뒤 다시 확인하세요.";
    } else {
      statusElement.textContent =
        "감지 준비 중입니다. 사이트 접근을 허용한 뒤 페이지를 새로고침하세요.";
    }
    return;
  }

  const replayableCount = items.filter(
    (item) => actionFor(item).enabled,
  ).length;
  statusElement.textContent = `${items.length}개 소스 중 ${replayableCount}개를 재생·저장할 수 있습니다.`;
  items
    .sort((a, b) => {
      if (a.kind === "manifest" && b.kind !== "manifest") return -1;
      if (a.kind !== "manifest" && b.kind === "manifest") return 1;
      return (b.detectedAt ?? "").localeCompare(a.detectedAt ?? "");
    })
    .forEach((item) => {
      const action = actionFor(item);
      const speedAction = speedUi.captureSpeedAction(item);
      const row = document.createElement("li");
      const details = document.createElement("div");
      const name = document.createElement("span");
      const meta = document.createElement("span");
      const url = document.createElement("span");
      const button = document.createElement("button");
      const actions = document.createElement("div");

      button.type = "button";
      button.className = "action-button";
      button.textContent = action.label;
      button.disabled = !action.enabled;
      details.className = "media-details";
      name.className = "media-name";
      meta.className = "media-meta";
      url.className = "media-url";
      name.textContent = `${item.format} · ${item.name}`;
      meta.textContent = `${kindLabel(item.kind)} · ${item.hits ?? 1}회 감지`;
      url.textContent =
        item.url ?? item.description ?? "재생 가능한 소스를 찾는 중입니다.";
      button.addEventListener("click", () =>
        activateItem(tab, item, button, action),
      );
      actions.className = "media-actions";
      actions.append(button);
      if (speedAction) {
        const speedButton = document.createElement("button");
        speedButton.type = "button";
        speedButton.className = "speed-button";
        speedButton.dataset.active = String(item.captureSpeedActive);
        speedButton.textContent = speedAction.label;
        speedButton.addEventListener("click", () =>
          setCaptureSpeed(tab, item, speedButton, speedAction),
        );
        actions.append(speedButton);
      }

      details.append(name, meta, url);
      appendCaptureProgress(details, item);
      row.append(details, actions);
      list.append(row);
    });
}

document.querySelector("#refresh").addEventListener("click", render);
api.storage?.onChanged?.addListener((changes, areaName) => {
  if (
    areaName !== "local" ||
    currentTabId == null ||
    isPreparing ||
    !changes[`mediaByTab-${currentTabId}`]
  ) {
    return;
  }
  window.clearTimeout(refreshTimer);
  refreshTimer = window.setTimeout(render, 120);
});
render();
