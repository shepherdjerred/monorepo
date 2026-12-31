import type { APIRoute } from "astro";
import { LLMS_TEXT } from "#src/lib/llms-text.ts";

export const GET: APIRoute = () =>
  new Response(LLMS_TEXT, {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
