// Cloud sync settings. Leave both empty to keep everything on this device only.
//
// Find them in your Supabase dashboard:
//   supabaseUrl → Project Settings → Data API → Project URL
//   supabaseKey → Project Settings → API Keys → the "publishable" key
//                 (older projects: the "anon public" key)
//
// The publishable/anon key is meant to be public. Your data is protected by the
// row level security rules in supabase/schema.sql, not by hiding this key.
// NEVER put the "secret" or "service_role" key here.
//
// If you change supabaseUrl, also update the two supabase.co addresses in the
// Content-Security-Policy at the top of index.html, or the browser will block sync.
window.GYM_CONFIG = {
  supabaseUrl: 'https://psqjffmroszdndylmpen.supabase.co',
  supabaseKey: 'sb_publishable_nYl1SkW9fed5Uh-fpufcTQ_nsX60q4J',
};
