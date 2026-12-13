// uKick - Meshranium Connect

const MESHRANIUM_HOST = "com.meshranium.connect";
const PROTOCOL_VERSION = 1;

function getRuntime() {
  return typeof browser !== "undefined" ? browser : chrome;
}

// Mobile uses the meshranium:// deep link.
function isMobileBrowser() {
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || "");
}

let browserNamePromise = null;

function detectBrowser() {
  if (!browserNamePromise) {
    browserNamePromise = resolveBrowserName();
  }
  return browserNamePromise;
}

async function resolveBrowserName() {
  const brandName = (b) => b?.brand ?? "";
  const matches = (brands, name) => brands.some((b) => brandName(b) === name);
  const uad = navigator.userAgentData;
  if (uad?.getHighEntropyValues) {
    const { fullVersionList } = await uad.getHighEntropyValues([
      "fullVersionList",
    ]);
    const brands = fullVersionList ?? [];
    if (matches(brands, "Microsoft Edge")) return "Edge";
    if (matches(brands, "Brave")) return "Brave";
    if (matches(brands, "Opera")) return "Opera";
    if (matches(brands, "Vivaldi")) return "Vivaldi";
    if (matches(brands, "Yandex")) return "Yandex";
    if (brands.some((b) => /firefox/i.test(brandName(b)))) return "Firefox";
    return "Chrome";
  }
  if (navigator.userAgent.includes("Firefox/")) return "Firefox";
  return "Chrome";
}

async function makeEnvelope(app, action, payload) {
  return {
    v: PROTOCOL_VERSION,
    id: crypto.randomUUID
      ? crypto.randomUUID().slice(0, 12)
      : Date.now().toString(36),
    origin: "extension",
    source: {
      type: "extension",
      id: "ukick@berkaygediz",
      name: "uKick",
      browser: await detectBrowser(),
    },
    app: app.toLowerCase(),
    action,
    payload,
  };
}

function rawSend(payload) {
  return new Promise((resolve) => {
    const runtime = getRuntime();
    runtime.runtime.sendNativeMessage(MESHRANIUM_HOST, payload, (response) => {
      const reached = !runtime.runtime.lastError;
      resolve({
        reached,
        response: reached ? response : null,
        error: reached ? null : runtime.runtime.lastError.message,
      });
    });
  });
}

export async function sendToMeshranium(app, action, payload) {
  const envelope = await makeEnvelope(app, action, payload);
  const res = await rawSend(envelope);
  if (!res.reached) return { ok: false, error: res.error };
  const response = res.response;
  const ok = response?.status !== "error";
  return {
    ok,
    data: response,
    error: ok
      ? null
      : (response?.code ??
        response?.message ??
        response?.app_message ??
        "host-error"),
  };
}

export async function getMeshraniumStatus() {
  const runtime = getRuntime();
  const { enableIntegrationsToggle: enabled } = await runtime.storage.local.get(
    "enableIntegrationsToggle",
  );
  if (enabled !== true) return { connected: false, reason: "disabled" };

  const granted = await chrome.permissions.contains({
    permissions: ["nativeMessaging"],
  });
  if (!granted) {
    if (isMobileBrowser()) {
      return {
        connected: true,
        mobile: true,
        relay: false,
        reason: "mobile-deeplink",
      };
    }
    return { connected: false, reason: "no-permission" };
  }

  const envelope = await makeEnvelope("meshranium", "ping", {});
  const res = await rawSend(envelope);
  return {
    connected: res.reached,
    relay: res.reached && res.response?.data?.relay === true,
    reason: res.reached ? null : res.error,
    data: res.response,
  };
}

let keepalivePort = null;
let keepaliveTimer = null;

function scheduleKeepaliveRetry() {
  if (keepaliveTimer) return;
  keepaliveTimer = setTimeout(() => {
    keepaliveTimer = null;
    startMeshraniumKeepalive();
  }, 30_000);
}

export async function startMeshraniumKeepalive() {
  const runtime = getRuntime();
  if (keepalivePort) return;
  const { enableIntegrationsToggle: enabled } = await runtime.storage.local.get(
    "enableIntegrationsToggle",
  );
  if (enabled !== true) return;
  let port;
  try {
    port = runtime.runtime.connectNative(MESHRANIUM_HOST);
  } catch (e) {
    scheduleKeepaliveRetry();
    return;
  }
  keepalivePort = port;
  port.onMessage.addListener(() => {});
  port.onDisconnect.addListener(() => {
    // Read lastError to avoid Firefox's unchecked error warning.
    const err = runtime.runtime.lastError;
    if (err) console.warn("Meshranium keepalive:", err.message);
    if (keepalivePort !== port) return;
    keepalivePort = null;
    scheduleKeepaliveRetry();
  });
  makeEnvelope("meshranium", "ping", {}).then((envelope) => {
    keepalivePort?.postMessage(envelope);
  });
}

export function stopMeshraniumKeepalive() {
  if (keepaliveTimer) {
    clearTimeout(keepaliveTimer);
    keepaliveTimer = null;
  }
  const port = keepalivePort;
  if (port) {
    keepalivePort = null;
    port.disconnect();
  }
}
