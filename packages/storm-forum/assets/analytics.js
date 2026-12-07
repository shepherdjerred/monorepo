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
  var pendingCopies = [];
  function captureCopy(detail) {
    if (
      window.sjAnalytics &&
      typeof window.sjAnalytics.capture === "function"
    ) {
      window.sjAnalytics.capture("storm_server_address_copied", detail);
      return;
    }
    if (pendingCopies.length < 20) {
      pendingCopies.push(detail);
    }
  }
  document.addEventListener("storm:server-address-copied", function (event) {
    captureCopy(event.detail);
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
    var queued = pendingCopies.slice();
    pendingCopies.length = 0;
    for (var i = 0; i < queued.length; i++) {
      captureCopy(queued[i]);
    }
  };
  document.head.appendChild(script);
})();
