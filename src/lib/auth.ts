import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import type { UserRole } from "@/types/database";

export const getAuthUser = cache(async () => {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  return user;
});

export const getCurrentUserRole = cache(async (): Promise<UserRole | null> => {
  const user = await getAuthUser();
  if (!user) return null;
  const supabase = createClient();
  const { data } = await supabase.from("profiles_mf").select("role").eq("id", user.id).single();
  return (data?.role as UserRole | undefined) ?? null;
});

/** True only when the database says this account is not on the allowlist. A failed check counts as "not known": RLS is
 *  what protects the data, so a temporary error must not lock an authorized user out of the page. */
export async function isKnownUnauthorized(): Promise<boolean> {
  const { data } = await createClient().rpc("mf_is_authorized");
  return data === false;
}
