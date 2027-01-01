import path from "node:path";

export const DATA_DIR = new URL("../../data", import.meta.url).pathname;

export const SQLITE_PATH = path.join(DATA_DIR, "leetcode.db");
