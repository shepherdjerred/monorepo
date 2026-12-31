import { createFailedRequestReporter } from "@shepherdjerred/errors-config/browser-failures";

/** One reporter for the page, so each failing request is reported once. */
export const reportFailedRequest = createFailedRequestReporter();
