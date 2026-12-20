// Server-side gate for "read a PDF/photo". Reading is on only when BOTH agree:
//  - the app: MF_AI_MODE=mock and not Vercel Production (aiMode), and
//  - the database: runtime_settings_mf marks it as a TEST database in mock mode (get_ai_extract_mode).
// Production's database is 'production' + 'off' and no API role can change that, so even a misconfigured
// deployment (e.g. a Preview pointing at Production with MF_AI_MODE=mock) can't store a reader result there.
import type { SupabaseClient } from "@supabase/supabase-js";
import { aiMode, type AiMode } from "./aiExtract";

export async function aiReadMode(supabase: SupabaseClient): Promise<AiMode> {
  if (aiMode() === "off") return "off";
  const { data, error } = await supabase.rpc("get_ai_extract_mode");
  return !error && data === "mock" ? "mock" : "off";
}
