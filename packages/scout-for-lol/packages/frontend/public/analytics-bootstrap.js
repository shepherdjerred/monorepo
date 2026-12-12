(function () {
  var nav = typeof navigator !== "undefined" ? navigator : undefined;
  var dnt = String((nav && nav.doNotTrack) || "")
    .trim()
    .toLowerCase();
  var windowDnt = String(window.doNotTrack || "")
    .trim()
    .toLowerCase();
  if (
    dnt === "1" ||
    dnt === "yes" ||
    windowDnt === "1" ||
    windowDnt === "yes" ||
    (nav && nav.globalPrivacyControl === true)
  ) {
    try {
      window.sessionStorage.removeItem("scout_install_touch");
    } catch {}
    return;
  }

  var currentScript = document.currentScript;
  if (!(currentScript instanceof HTMLScriptElement)) return;

  var projectToken = currentScript.dataset["analyticsProjectToken"];
  var ingestHost = currentScript.dataset["analyticsIngestHost"];
  var siteKey = currentScript.dataset["analyticsSiteKey"];
  var siteDomain = currentScript.dataset["analyticsSiteDomain"];
  var captureFriction = currentScript.dataset["analyticsCaptureFriction"];
  if (
    !projectToken ||
    ingestHost !== "https://t.sjer.red" ||
    !siteKey ||
    !siteDomain ||
    (captureFriction !== "true" && captureFriction !== "false")
  ) {
    return;
  }

  var ANON_ID_KEY = "_sj_aid";
  var IDENTIFIED_KEY = "_sj_identified";
  var SESSION_ID_KEY = "_sj_sid";
  var SESSION_PROPS_KEY = "_sj_sprops";
  var pendingCaptures = [];

  if (!window.sjAnalytics) {
    window.sjAnalytics = {
      capture: function (event, properties, options) {
        if (pendingCaptures.length < 50) {
          pendingCaptures.push([event, properties, options]);
        }
      },
      identify: function () {},
      reset: function () {},
      getSessionId: function () {
        return "";
      },
      getDistinctId: function () {
        return "";
      },
      register: function () {},
      registerForSession: function () {},
      unregisterForSession: function () {},
    };
  }

  function safeStorage(name) {
    try {
      return window[name];
    } catch {
      return undefined;
    }
  }

  function readCookieValue(name) {
    var cookieHeader = "";
    try {
      cookieHeader = document.cookie || "";
    } catch {
      return null;
    }
    var prefix = name + "=";
    var parts = cookieHeader.split(";");
    for (var i = 0; i < parts.length; i++) {
      var part = parts[i].trim();
      if (part.indexOf(prefix) === 0) {
        var encoded = part.slice(prefix.length);
        if (!encoded) return null;
        try {
          return decodeURIComponent(encoded);
        } catch {
          return encoded;
        }
      }
    }
    return null;
  }

  function clearGuildSessionProperty() {
    var sessionStorageRef = safeStorage("sessionStorage");
    if (!sessionStorageRef) return;
    try {
      var raw = sessionStorageRef.getItem(SESSION_PROPS_KEY);
      if (!raw) return;
      var parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        delete parsed["guild_id"];
        if (Object.keys(parsed).length === 0) {
          sessionStorageRef.removeItem(SESSION_PROPS_KEY);
        } else {
          sessionStorageRef.setItem(SESSION_PROPS_KEY, JSON.stringify(parsed));
        }
      }
    } catch {
      // Ignore storage errors in restricted contexts.
    }
  }

  function clearPersistedIdentity() {
    try {
      document.cookie =
        ANON_ID_KEY + "=; SameSite=Lax; Secure; Max-Age=0; Path=/";
    } catch {
      // Ignore cookie write failures.
    }
    var localStorageRef = safeStorage("localStorage");
    if (localStorageRef) {
      try {
        localStorageRef.removeItem(ANON_ID_KEY);
        localStorageRef.removeItem(IDENTIFIED_KEY);
      } catch {
        // Ignore storage errors.
      }
    }
    var sessionStorageRef = safeStorage("sessionStorage");
    if (sessionStorageRef) {
      try {
        sessionStorageRef.removeItem(SESSION_ID_KEY);
        sessionStorageRef.removeItem(SESSION_PROPS_KEY);
      } catch {
        // Ignore storage errors.
      }
    }
  }

  function reconcilePersistedStorage(session) {
    clearGuildSessionProperty();
    var localStorageRef = safeStorage("localStorage");
    var isIdentified = false;
    var cookieId = readCookieValue(ANON_ID_KEY);
    var localId = null;
    if (localStorageRef) {
      try {
        isIdentified = localStorageRef.getItem(IDENTIFIED_KEY) === "1";
        localId = localStorageRef.getItem(ANON_ID_KEY);
      } catch {
        isIdentified = false;
      }
    }
    var storedId = cookieId || localId;
    // If the _sj_aid cookie survived without a matching localStorage entry or
    // identified marker, its provenance is ambiguous and could belong to a
    // prior signed-in account. Clear before identifying or reusing it.
    var ambiguousCookieOnly = !isIdentified && Boolean(cookieId) && !localId;
    if (ambiguousCookieOnly) {
      if (
        session.analyticsUserId === null ||
        cookieId !== session.analyticsUserId
      ) {
        clearPersistedIdentity();
      }
      return;
    }
    if (!isIdentified) return;
    if (
      session.analyticsUserId === null ||
      storedId !== session.analyticsUserId
    ) {
      clearPersistedIdentity();
    }
  }

  function parseSession(payload) {
    if (payload === null || typeof payload !== "object") return undefined;
    var result = payload["result"];
    if (result === null || typeof result !== "object") return undefined;
    var data = result["data"];
    if (data === null || typeof data !== "object") return undefined;
    var user = data["user"];
    if (user === null) return { analyticsUserId: null };
    if (typeof user !== "object") return undefined;
    var analyticsUserId = user["analyticsUserId"];
    if (typeof analyticsUserId !== "string" || analyticsUserId.length === 0) {
      return undefined;
    }
    return { analyticsUserId: analyticsUserId };
  }

  async function bootstrap() {
    var response;
    try {
      response = await window.fetch("/trpc/auth.sessionState", {
        credentials: "same-origin",
        headers: { Accept: "application/json" },
      });
    } catch {
      return;
    }
    if (!response.ok) return;

    var payload;
    try {
      payload = await response.json();
    } catch {
      return;
    }
    var session = parseSession(payload);
    if (session === undefined) return;

    reconcilePersistedStorage(session);

    // This same-tab touch survives the sign-in redirect, but never carries an
    // advertising click identifier or leaves the browser before installation.
    var query = new URLSearchParams(
      window.location ? window.location.search : "",
    );
    var source = (query.get("utm_source") || "").trim().toLowerCase();
    if (source === "pinterest") {
      try {
        window.sessionStorage.setItem(
          "scout_install_touch",
          JSON.stringify({
            source: source,
            observedAt: Date.now(),
            owner: session.analyticsUserId,
          }),
        );
      } catch {}
    }

    var script = document.createElement("script");
    script.defer = true;
    script.src = ingestHost + "/t.js";
    script.setAttribute("data-site", siteKey);
    script.setAttribute("data-token", projectToken);
    script.setAttribute("data-ingest", ingestHost);
    script.setAttribute("data-allowed-hosts", siteDomain);
    script.setAttribute("data-friction", captureFriction);
    script.onload = function () {
      var api = window.sjAnalytics;
      if (!api || typeof api.capture !== "function") return;
      api.unregisterForSession("guild_id");
      api.register({
        site_key: siteKey,
        site_hostname: siteDomain,
      });
      if (session.analyticsUserId !== null) {
        api.identify(session.analyticsUserId);
      }
      var queued = pendingCaptures.slice();
      pendingCaptures.length = 0;
      for (var i = 0; i < queued.length; i++) {
        api.capture(queued[i][0], queued[i][1], queued[i][2]);
      }
    };
    var firstScript = document.getElementsByTagName("script")[0];
    if (firstScript && firstScript.parentNode) {
      firstScript.parentNode.insertBefore(script, firstScript);
    } else if (document.head) {
      document.head.appendChild(script);
    }
  }

  void bootstrap();
})();
