(function () {
  // Only the production portal participates in campaign reporting.
  if (window.location.hostname !== "ts-mc.net") return;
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
  document.head.appendChild(script);
  document.addEventListener("storm:server-address-copied", function (event) {
    if (
      window.sjAnalytics &&
      typeof window.sjAnalytics.capture === "function"
    ) {
      window.sjAnalytics.capture("storm_server_address_copied", event.detail);
    }
  });
})();
