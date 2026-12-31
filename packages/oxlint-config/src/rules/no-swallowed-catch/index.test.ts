import { RuleTester } from "@typescript-eslint/rule-tester";
import { afterAll, describe, it } from "vitest";
import { noSwallowedCatch } from "./index.js";

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

const ok = (code: string, filename = "src/server/handler.ts") => ({
  code,
  filename,
});

const badBlock = (code: string, filename = "src/server/handler.ts") => ({
  code,
  filename,
  errors: [{ messageId: "emptyCatchBlock" as const }],
});

const badPromise = (code: string, filename = "src/server/handler.ts") => ({
  code,
  filename,
  errors: [{ messageId: "silentPromiseCatch" as const }],
});

new RuleTester().run("no-swallowed-catch", noSwallowedCatch, {
  valid: [
    // Logged or rethrown catch blocks
    ok("try { work(); } catch (err) { logger.error(err); }"),
    ok(
      "try { work(); } catch (err) { throw new Error('failed', { cause: err }); }",
    ),
    ok("try { work(); } catch { return fallback; }"),

    // Handled promise rejections
    ok("promise.catch((err) => { logger.error(err); });"),
    ok("promise.catch((err) => { logger.warn(err); return null; });"),
    ok("promise.catch((err) => void reportFailure(err));"),
    ok("promise.catch((err) => { return void reportFailure(err); });"),
    ok("promise.catch(handleError);"),
    ok("promise.catch(() => fallbackValue);"),
    ok("promise.catch(() => []);"),
    ok("promise.catch(() => ({ ok: false }));"),

    // Non-catch methods with empty callbacks are untouched
    ok("promise.then(() => {});"),
    ok("promise.finally(() => {});"),

    // Test and fixture exemptions
    ok("try { work(); } catch {}", "src/server/handler.test.ts"),
    ok("try { work(); } catch { /* ignore */ }", "src/server/handler.spec.tsx"),
    ok("promise.catch(() => {});", "packages/app/test/helper.ts"),
    ok("promise.catch(() => null);", "packages/app/tests/helper.ts"),
    ok("promise.catch(() => undefined);", "packages/app/__tests__/helper.ts"),
    ok("promise.catch(() => false);", "packages/app/fixtures/data.ts"),
    ok("try { work(); } catch {}", "packages/app/e2e/smoke.ts"),
  ],
  invalid: [
    badBlock("try { work(); } catch {}"),
    badBlock("try { work(); } catch (e) {}"),
    badBlock("try { work(); } catch { /* intentionally ignored */ }"),
    badBlock("try { work(); } catch (_err) { // ignore\n }"),
    badPromise("promise.catch(() => {});"),
    badPromise("promise.catch((_err) => { /* ignore */ });"),
    badPromise("promise.catch(() => undefined);"),
    badPromise("promise.catch(() => null);"),
    badPromise("promise.catch(() => false);"),
    badPromise("promise.catch(() => void 0);"),
    badPromise("promise.catch(() => { return; });"),
    badPromise("promise.catch(() => { return undefined; });"),
    badPromise("promise.catch(() => { return null; });"),
    badPromise("promise.catch(() => { return false; });"),
    badPromise("promise.catch(function () {});"),
    badPromise("promise.catch(function () { return null; });"),
    badPromise("promise?.catch(() => {});"),
    badPromise('promise["catch"](() => undefined);'),
    badPromise("doWork().catch(() => false);", "src/client/App.tsx"),
  ],
});
