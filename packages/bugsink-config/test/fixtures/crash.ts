import { initServerErrorReporting } from "@shepherdjerred/bugsink-config/server";

initServerErrorReporting();
if (process.argv[2] === "exception")
  setTimeout(() => {
    throw new Error("crashed in a timer", { cause: new Error("disk is full") });
  }, 1);
else void Promise.reject(new Error("rejected and nobody noticed"));
setTimeout(() => {
  process.exit(0);
}, 5000);
