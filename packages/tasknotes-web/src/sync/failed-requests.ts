import { createFailedRequestReporter } from "@shepherdjerred/bugsink-config/browser-failures";

/** One reporter for the page, so each failing request is reported once. */
export const reportFailedRequest = createFailedRequestReporter();
