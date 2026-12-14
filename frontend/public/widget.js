(function () {
  "use strict";

  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (window.__ZALISK_WIDGET_LOADED__) return;
  window.__ZALISK_WIDGET_LOADED__ = true;

  var scriptEl =
    document.currentScript ||
    document.querySelector("script[data-company][src*='widget.js']");

  var companySlug = scriptEl ? scriptEl.getAttribute("data-company") : null;
  if (!companySlug) {
    console.warn("[Zalisk Widget] Attribut data-company manquant sur la balise <script>.");
    return;
  }

  var zaliskOrigin = window.location.origin;
  try {
    if (scriptEl && scriptEl.src) {
      zaliskOrigin = new URL(scriptEl.src, window.location.href).origin;
    }
  } catch (e) {}

  var overridePosition = scriptEl ? scriptEl.getAttribute("data-position") : null;
  var overrideColor = scriptEl ? scriptEl.getAttribute("data-color") : null;

  var state = {
    open: false,
    ready: false,
    unread: 0,
    identifyPayload: null,
    config: null,
    iframe: null,
    panel: null,
    launcher: null,
    badge: null,
  };

  function postToFrame(message) {
    if (!state.iframe || !state.iframe.contentWindow) return;
    try {
      state.iframe.contentWindow.postMessage(message, zaliskOrigin);
    } catch (e) {}
  }

  function updateUnreadBadge() {
    if (!state.badge) return;
    if (state.unread > 0 && !state.open) {
      state.badge.textContent = state.unread > 9 ? "9+" : String(state.unread);
      state.badge.style.display = "flex";
    } else {
      state.badge.style.display = "none";
    }
  }

  function setOpen(nextOpen) {
    state.open = Boolean(nextOpen);
    if (!state.panel || !state.launcher) return;
    if (state.open) {
      state.unread = 0;
      updateUnreadBadge();
      state.panel.style.opacity = "1";
      state.panel.style.transform = "translateY(0) scale(1)";
      state.panel.style.pointerEvents = "auto";
      state.launcher.setAttribute("aria-expanded", "true");
      postToFrame({ type: "zalisk:opened" });
    } else {
      state.panel.style.opacity = "0";
      state.panel.style.transform = "translateY(14px) scale(0.97)";
      state.panel.style.pointerEvents = "none";
      state.launcher.setAttribute("aria-expanded", "false");
    }
  }

  function handleCommand(cmd, payload) {
    if (cmd === "open") {
      setOpen(true);
    } else if (cmd === "close") {
      setOpen(false);
    } else if (cmd === "toggle") {
      setOpen(!state.open);
    } else if (cmd === "identify" && payload && typeof payload === "object") {
      state.identifyPayload = {
        name: typeof payload.name === "string" ? payload.name.trim() : undefined,
        email: typeof payload.email === "string" ? payload.email.trim() : undefined,
        phone: typeof payload.phone === "string" ? payload.phone.trim() : undefined,
      };
      if (state.ready) {
        postToFrame({ type: "zalisk:identify", payload: state.identifyPayload });
      }
    }
  }

  // Expose public SDK & drain pre-load queue
  var queued =
    typeof window.Zalisk === "function" && Array.isArray(window.Zalisk.q)
      ? window.Zalisk.q.slice()
      : [];

  var sdk = function (cmd, payload) {
    handleCommand(cmd, payload);
  };
  sdk.open = function () { handleCommand("open"); };
  sdk.close = function () { handleCommand("close"); };
  sdk.toggle = function () { handleCommand("toggle"); };
  sdk.identify = function (payload) { handleCommand("identify", payload); };
  window.Zalisk = sdk;

  for (var i = 0; i < queued.length; i++) {
    try {
      handleCommand(queued[i][0], queued[i][1]);
    } catch (e) {}
  }

  function mountWidget(payload) {
    var widget = (payload && payload.widget) || {};
    var company = (payload && payload.company) || {};
    if (widget.enabled === false || payload.originAllowed === false) return;

    state.config = widget;
    var pos = overridePosition === "left" || overridePosition === "right"
      ? overridePosition
      : widget.position === "left"
      ? "left"
      : "right";
    var accent =
      overrideColor && /^#[0-9a-fA-F]{6}$/.test(overrideColor)
        ? overrideColor
        : widget.accentColor || "#0D1B3D";

    // Responsive stylesheet scoped with unique prefix
    var style = document.createElement("style");
    style.textContent =
      "#zalisk-widget-root{position:fixed;bottom:20px;" +
      pos +
      ":20px;z-index:2147483000;font-family:Inter,-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;}" +
      "#zalisk-widget-panel{position:fixed;bottom:84px;" +
      pos +
      ":20px;width:388px;max-width:calc(100vw - 24px);height:600px;max-height:calc(100vh - 110px);border-radius:18px;overflow:hidden;background:#ffffff;border:1px solid rgba(13,27,61,0.12);box-shadow:0 22px 60px rgba(13,27,61,0.20),0 4px 16px rgba(13,27,61,0.08);opacity:0;transform:translateY(14px) scale(0.97);pointer-events:none;transition:opacity 180ms ease,transform 200ms cubic-bezier(0.16,1,0.3,1);z-index:2147483001;}" +
      "#zalisk-widget-launcher{display:inline-flex;align-items:center;gap:9px;height:52px;padding:0 18px 0 16px;border-radius:9999px;border:none;cursor:pointer;color:#ffffff;font-size:13.5px;font-weight:600;box-shadow:0 10px 28px rgba(13,27,61,0.22);transition:transform 150ms ease,box-shadow 150ms ease;}" +
      "#zalisk-widget-launcher:hover{transform:translateY(-2px);box-shadow:0 14px 32px rgba(13,27,61,0.28);}" +
      "#zalisk-widget-badge{position:absolute;top:-4px;right:-4px;min-width:20px;height:20px;padding:0 5px;border-radius:9999px;background:#e11d48;color:#fff;font-size:11px;font-weight:700;display:none;align-items:center;justify-content:center;border:2px solid #fff;}" +
      "@media (max-width:520px){#zalisk-widget-panel{top:0;left:0;right:0;bottom:0;width:100vw;max-width:100vw;height:100dvh;max-height:100dvh;border-radius:0;border:none;}}";
    document.head.appendChild(style);

    var root = document.createElement("div");
    root.id = "zalisk-widget-root";

    var panel = document.createElement("div");
    panel.id = "zalisk-widget-panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Assistance " + (company.name || "Zalisk"));

    var iframe = document.createElement("iframe");
    iframe.src =
      zaliskOrigin +
      "/widget/" +
      encodeURIComponent(companySlug) +
      "?embed=1&hostOrigin=" +
      encodeURIComponent(window.location.origin);
    iframe.title = "Assistance " + (company.name || "Zalisk");
    iframe.style.width = "100%";
    iframe.style.height = "100%";
    iframe.style.border = "0";
    iframe.style.display = "block";
    iframe.setAttribute("allow", "clipboard-write");
    panel.appendChild(iframe);

    var launcher = document.createElement("button");
    launcher.id = "zalisk-widget-launcher";
    launcher.type = "button";
    launcher.style.backgroundColor = accent;
    launcher.style.position = "relative";
    launcher.setAttribute("aria-expanded", "false");
    launcher.setAttribute("aria-label", widget.launcherLabel || "Ouvrir l'assistance");
    launcher.innerHTML =
      '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>' +
      "<span>" +
      String(widget.launcherLabel || "Besoin d'aide ?").replace(/[<>&]/g, "") +
      "</span>";

    var badge = document.createElement("span");
    badge.id = "zalisk-widget-badge";
    launcher.appendChild(badge);

    launcher.addEventListener("click", function () {
      setOpen(!state.open);
    });

    root.appendChild(panel);
    root.appendChild(launcher);
    document.body.appendChild(root);

    state.iframe = iframe;
    state.panel = panel;
    state.launcher = launcher;
    state.badge = badge;

    window.addEventListener("message", function (event) {
      if (event.origin !== zaliskOrigin) return;
      var data = event.data || {};
      if (data.type === "zalisk:ready") {
        state.ready = true;
        if (state.identifyPayload) {
          postToFrame({ type: "zalisk:identify", payload: state.identifyPayload });
        }
      } else if (data.type === "zalisk:close") {
        setOpen(false);
      } else if (data.type === "zalisk:unread" && typeof data.count === "number") {
        if (!state.open) {
          state.unread = data.count;
          updateUnreadBadge();
        }
      }
    });
  }

  var configUrl =
    zaliskOrigin +
    "/api/public/companies/" +
    encodeURIComponent(companySlug) +
    "/widget-config?hostOrigin=" +
    encodeURIComponent(window.location.origin);

  fetch(configUrl, { method: "GET", credentials: "omit" })
    .then(function (r) { return r.json(); })
    .then(function (json) {
      if (json && json.success) {
        mountWidget(json.data || json);
      }
    })
    .catch(function (err) {
      console.warn("[Zalisk Widget] Impossible de charger la configuration:", err);
    });
})();
