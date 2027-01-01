import { appendFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { DATA_DIR } from "./lib/config.ts";
import {
  DEFAULT_GZIP_LEVEL,
  hasProblemsList,
  PROBLEMS_LIST_FILENAME,
  readAllProblemsIfExists,
  readProblemsList,
  writeAllProblems,
} from "./lib/data-archive.ts";
import {
  CloudflareBlockError,
  LeetCodeClient,
} from "./lib/leetcode-graphql.ts";
import { formatDuration, timestamp } from "./lib/format.ts";

const ProblemListSchema = z.array(z.object({ titleSlug: z.string() }));
const QuestionResponseSchema = z.object({
  question: z.unknown().nullable(),
});

const ERROR_LOG_PATH = path.join(DATA_DIR, "errors.log");
const CHECKPOINT_INTERVAL = 25;
const CHECKPOINT_GZIP_LEVEL = 6;

const DETAIL_QUERY = `
query getQuestionDetail($titleSlug: String!) {
  question(titleSlug: $titleSlug) {
    questionId
    questionFrontendId
    title
    titleSlug
    difficulty
    content
    hints
    metaData
    stats
    likes
    dislikes
    isPaidOnly
    similarQuestions
    exampleTestcaseList
    companyTagStatsV2
    topicTags { name slug }
    codeSnippets { lang langSlug code }
    solution { id content canSeeDetail paidOnly }
  }
}`;

let shuttingDown = false;
const stats = { ok: 0, skipped: 0, errors: 0 };

async function appendErrorLog(slug: string, message: string) {
  const line = `[${timestamp()}] ${slug}: ${message}\n`;
  await appendFile(ERROR_LOG_PATH, line);
}

function printProgress(current: number, total: number, startTime: number) {
  const pct = ((current / total) * 100).toFixed(1);
  const elapsed = Date.now() - startTime;
  const rate = current / (elapsed / 1000);
  const remaining = (total - current) / rate;
  const eta = formatDuration(remaining * 1000);
  console.log(
    `\n[Progress] ${String(current)}/${String(total)} (${pct}%) | ${String(stats.ok)} ok, ${String(stats.skipped)} skip, ${String(stats.errors)} err | ${formatDuration(elapsed)} elapsed | eta ${eta}\n`,
  );
}

type FetchContext = {
  client: LeetCodeClient;
  problems: Map<string, unknown>;
  slug: string;
  current: number;
  total: number;
};

async function fetchAndSaveProblem({
  client,
  problems,
  slug,
  current,
  total,
}: FetchContext): Promise<"continue" | "blocked"> {
  try {
    const start = performance.now();
    const result = await client.query(DETAIL_QUERY, { titleSlug: slug });
    const elapsed = Math.round(performance.now() - start);

    if (result.errors) {
      const msg = result.errors.map((e) => e.message).join("; ");
      console.log(
        `[${timestamp()}] [${String(current)}/${String(total)}] ${slug} — GraphQL error: ${msg}`,
      );
      await appendErrorLog(slug, `GraphQL error: ${msg}`);
      stats.errors++;
      return "continue";
    }

    const parsed = QuestionResponseSchema.safeParse(result.data);
    const question = parsed.success ? parsed.data.question : null;
    if (question == null) {
      console.log(
        `[${timestamp()}] [${String(current)}/${String(total)}] ${slug} — null response (premium?)`,
      );
      await appendErrorLog(slug, "null question response");
      stats.errors++;
      return "continue";
    }

    problems.set(slug, question);
    stats.ok++;
    console.log(
      `[${timestamp()}] [${String(current)}/${String(total)}] ${slug} — 200 OK (${String(elapsed)}ms)`,
    );
    return "continue";
  } catch (error) {
    if (error instanceof CloudflareBlockError) {
      console.error(`\n[${timestamp()}] [BLOCKED] ${error.message}`);
      console.error(
        "Cloudflare blocked us. Progress is saved — re-run to continue.",
      );
      await appendErrorLog(slug, error.message);
      return "blocked";
    }

    const msg = error instanceof Error ? error.message : String(error);
    console.error(
      `[${timestamp()}] [${String(current)}/${String(total)}] ${slug} — ERROR: ${msg}`,
    );
    await appendErrorLog(slug, msg);
    stats.errors++;
    return "continue";
  }
}

function printFinalSummary(total: number, startTime: number): void {
  const elapsed = formatDuration(Date.now() - startTime);
  console.log(`\n${"=".repeat(60)}`);
  console.log(
    `[${timestamp()}] Scrape ${shuttingDown ? "interrupted" : "complete"}`,
  );
  console.log(`  Total:   ${String(total)}`);
  console.log(`  OK:      ${String(stats.ok)}`);
  console.log(`  Skipped: ${String(stats.skipped)} (already existed)`);
  console.log(`  Errors:  ${String(stats.errors)}`);
  console.log(`  Elapsed: ${elapsed}`);
  if (stats.errors > 0) {
    console.log(`  See ${ERROR_LOG_PATH} for error details`);
  }
  console.log("=".repeat(60));
}

function shutdown(): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(
    `\n[${timestamp()}] Shutting down gracefully — finishing current request...`,
  );
}

async function main() {
  if (!(await hasProblemsList(DATA_DIR))) {
    console.error(
      `Problem list not found at ${path.join(DATA_DIR, PROBLEMS_LIST_FILENAME)}. Run scrape:list first.`,
    );
    process.exit(1);
  }

  const problemList = ProblemListSchema.parse(await readProblemsList(DATA_DIR));
  console.log(
    `[${timestamp()}] Loaded ${String(problemList.length)} problems from list`,
  );

  // Load existing archive for resume
  const problems = await readAllProblemsIfExists(DATA_DIR);
  const initialCount = problems.size;
  console.log(
    `[${timestamp()}] Found ${String(initialCount)} already fetched — will skip those`,
  );

  const toFetch = problemList.filter((p) => !problems.has(p.titleSlug));
  const total = problemList.length;
  let current = initialCount;
  stats.skipped = initialCount;

  console.log(
    `[${timestamp()}] Fetching ${String(toFetch.length)} remaining problems...\n`,
  );

  const client = new LeetCodeClient(2000, 5000);
  const startTime = Date.now();
  let unsavedCount = 0;

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  try {
    for (const problem of toFetch) {
      if (shuttingDown) break;

      current++;
      const okBefore = stats.ok;
      const status = await fetchAndSaveProblem({
        client,
        problems,
        slug: problem.titleSlug,
        current,
        total,
      });
      if (stats.ok > okBefore) {
        unsavedCount++;
      }
      if (unsavedCount >= CHECKPOINT_INTERVAL) {
        await writeAllProblems(problems, DATA_DIR, {
          level: CHECKPOINT_GZIP_LEVEL,
        });
        unsavedCount = 0;
      }
      if (status === "blocked") break;

      // Print summary every 100 problems
      if ((current - initialCount) % 100 === 0) {
        printProgress(current, total, startTime);
      }
    }
  } finally {
    if (stats.ok > 0) {
      await writeAllProblems(problems, DATA_DIR, {
        level: DEFAULT_GZIP_LEVEL,
      });
    }
  }

  printFinalSummary(total, startTime);
}

try {
  await main();
} catch (error: unknown) {
  const msg = error instanceof Error ? error.message : String(error);
  console.error(`\n[FATAL] ${msg}`);
  process.exit(1);
}
