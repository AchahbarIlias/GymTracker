# Gym Tracker

A small personal web app for gym splits and workout logging. It's plain HTML, CSS and JavaScript with no build step. Cloud sync through Supabase is optional.

- **Splits (templates):** make a template for each training day with exercises, target sets × reps and notes (seat height, tempo…).
- **Exercise library:** pick exercises from a built-in list of about 130, grouped by muscle, with search ("pull up" finds Pull-up). If yours isn't there, add it as a custom exercise straight from the picker, or under Settings → Exercise library, where you can also delete custom ones.
- **At the gym:** press **Start** on a split. Every exercise shows what you did last time. Fill in kg and reps per set and tick it off.
  - If you tick an empty set, it's filled in with the suggested value (your previous set, or the same set last time).
  - Ticking a set starts a rest timer (default 90 s; change it in Settings).
  - A workout in progress is saved as you type, so closing the tab or locking your phone doesn't lose it.
- **History:** every finished workout, with duration, sets, volume and PR badges.
- **Progress:** each exercise's best weight, estimated 1RM and every session you've logged.
- **Backup:** export and import your data as JSON from Settings.
- **Cloud sync (optional):** sign in to back up everything to your own Supabase database and sync it between your phone and other devices.

The app always saves to the browser's `localStorage` first, so it's instant and works with no signal. Without sync, the data stays on that device and browser, so export a backup now and then. With sync, every change is also sent to Supabase when there's a connection.

## Run it

```powershell
npm start
```

Open http://localhost:5173. The server also prints a `http://192.168.x.x:5173` address. Open that on your phone while it's on the same Wi-Fi (Windows may ask you to allow Node through the firewall).

## Use it on your phone at the gym

To use it anywhere, host the folder as a static site. Any static host works because the app has no server of its own (sync talks to Supabase directly). For example:

- **GitHub Pages:** push this folder to a repo, then go to Settings → Pages → deploy from the `main` branch, root folder.
- **Netlify Drop:** drag the folder onto https://app.netlify.com/drop.

Then open the URL on your phone and choose **Add to Home Screen** so it opens like an app.

## Set up cloud sync (Supabase)

You only need to do this once. It takes about 10 minutes.

1. **Create a project.** Sign up at https://supabase.com (the free plan is enough) and create a new project. Pick the region closest to you and save the database password somewhere safe. The app doesn't need it.
2. **Create the tables.** In the project, open **SQL Editor → New query**, paste everything from [`supabase/schema.sql`](supabase/schema.sql) and press **Run**. This creates three tables (`templates`, `sessions`, `custom_exercises`) with row level security, so each account can only see its own data.
3. **Connect the app.** Open **Project Settings**:
   - **Data API:** copy the **Project URL**.
   - **API Keys:** copy the **publishable** key (in older projects it's called the **anon public** key).

   Paste both into [`config.js`](config.js). The publishable key is meant to be public. Never use the `secret` or `service_role` key.
4. **Set the sign-in links.** In **Authentication → URL Configuration**:
   - Set **Site URL** to where the app is hosted, e.g. `https://yourname.github.io/gymtracker/`.
   - Under **Redirect URLs**, add that same address and `http://localhost:5173/`.

   The links in confirmation and password-reset emails then lead back to the app.
5. **Create your account.** Open the app → **Settings → Create account**, confirm the email, then sign in. Whatever is on the device at that point is uploaded. On your other devices, sign in with the same account and everything appears.

Optional: if you don't want the confirmation email, turn off **Authentication → Sign In / Providers → Email → Confirm email**.

**How sync behaves**

- Changes are saved on the device first, then uploaded a moment later. Without signal, the cloud icon at the top turns orange and the changes upload once you're back online.
- Each split, workout and custom exercise syncs on its own. If you edit the same one on two devices, the edit that reaches Supabase last wins.
- A workout in progress stays on the device it was started on. It's uploaded when you finish it.
- Signing out removes the data from that device. It stays in your account.
- Free Supabase projects pause after a week with no activity. The app keeps working on the device, and you can resume the project from the Supabase dashboard.
