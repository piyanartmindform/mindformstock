// Server-side gate for "read a PDF/photo". Reading is on only when BOTH agree:
//  - the app: MF_AI_MODE lists the reader ("mock" never in Production; "live" only with OPENAI_API_KEY), and
//  - the database: runtime_settings_mf picks that reader (get_ai_extract_mode). An admin turns 'live' on or off in
//    Settings; 'mock' exists only in a test database.
// So a deployment without the key can't read for real even if the switch is on, and a deployment with the key reads
// nothing until an admin turns the switch on. The database also refuses reservations/results by itself.
import type { SupabaseClient } from "@supabase/supabase-js";
import { allowedAiModes, type AiMode } from "./aiExtract";

export async function aiReadMode(supabase: SupabaseClient): Promise<AiMode> {
  const allowed = allowedAiModes();
  if (allowed.length === 0) return "off";
  const { data, error } = await supabase.rpc("get_ai_extract_mode");
  return !error && allowed.includes(data) ? (data as AiMode) : "off";
}
