/** The query reference moved to the docs, which are a site of their own. */
export const REPORT_HELP_DOCS_PATH = "/docs/reference/scoutql/";

/** Old `reports/help` links leave the app for the docs. */
function leaveForQueryDocs(): null {
  globalThis.location.replace(REPORT_HELP_DOCS_PATH);
  return null;
}

export const reportHelpRoute = {
  path: "reports/help",
  loader: leaveForQueryDocs,
  element: null,
};
