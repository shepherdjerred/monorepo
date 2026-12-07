(function () {
  // Only the production portal participates in campaign reporting.
  var dnt =
    (typeof navigator !== "undefined" && navigator.doNotTrack) ||
    window.doNotTrack;
  if (
    window.location.hostname !== "ts-mc.net" ||
    dnt === "1" ||
    dnt === "yes" ||
    (typeof navigator !== "undefined" &&
      navigator.globalPrivacyControl === true)
  ) {
    return;
  }
  var pendingEvents = [];
  function captureEvent(name, detail) {
    if (
      window.sjAnalytics &&
      typeof window.sjAnalytics.capture === "function"
    ) {
      window.sjAnalytics.capture(name, detail);
      return;
    }
    if (pendingEvents.length < 20) {
      pendingEvents.push([name, detail]);
    }
  }
  document.addEventListener("storm:server-address-copied", function (event) {
    captureEvent("storm_server_address_copied", event.detail);
  });
  document.addEventListener("click", function (event) {
    var target = event.target;
    if (!target || typeof target.closest !== "function") {
      return;
    }
    var link = target.closest("a[data-storm-discord-surface]");
    if (!link) {
      return;
    }
    var surface = link.getAttribute("data-storm-discord-surface") || "forum";
    var href = link.getAttribute("href") || "";
    var prefix = "https://discord.gg/";
    var code =
      href.indexOf(prefix) === 0
        ? href.slice(prefix.length).split(/[/?#]/)[0]
        : "";
    var props = { surface: surface, placement: "forum" };
    if (code) {
      props.code = code;
    }
    captureEvent("storm_discord_clicked", props);
  });
  var script = document.createElement("script");
  script.defer = true;
  script.src = "https://t.sjer.red/t.js";
  script.setAttribute("data-site", "ts-mc");
  script.setAttribute(
    "data-token",
    "phc_uHgQEjvzAfgawsBscWRWKdynJ2bFtpPAECMEwoLWSSXh",
  );
  script.setAttribute("data-ingest", "https://t.sjer.red");
  script.setAttribute("data-allowed-hosts", "ts-mc.net");
  script.onload = function () {
    var queued = pendingEvents.slice();
    pendingEvents.length = 0;
    for (var i = 0; i < queued.length; i++) {
      captureEvent(queued[i][0], queued[i][1]);
    }
  };
  document.head.appendChild(script);
})();
