import path from "node:path";

const DATA_DIR = new URL("../../data", import.meta.url).pathname;

export const SQLITE_PATH = path.join(DATA_DIR, "leetcode.db");
