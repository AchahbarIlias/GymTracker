# Gym Tracker

A small personal web app for gym splits and workout logging. It's plain HTML, CSS and JavaScript with no build step. With Supabase set up in `config.js`, the app opens with a login screen and only accounts you allow can use it. Without it, the app runs on one device with no login.

- **Splits (templates):** make a template for each training day with exercises, target sets × reps and notes (seat height, tempo…).
- **Exercise library:** pick exercises from a built-in list of about 130, grouped by muscle, with search ("pull up" finds Pull-up). If yours isn't there, add it as a custom exercise straight from the picker, or under Settings → Exercise library, where you can also delete custom ones.
- **At the gym:** press **Start** on a split. Every exercise shows what you did last time. Exercises are folded; open them one at a time and fill in kg and reps per set.
  - The grey numbers are suggestions (the previous set, last time, or the target). Only filled-in numbers are saved; **Fill in** copies the grey ones for you.
  - Plank, dead hang and cardio are logged in minutes (`3` or `1:30`). Custom exercises can be set to minutes too.
  - Only the day and time you start and finish are recorded. There are no timers.
  - A workout in progress is saved as you type, so closing the tab or locking your phone doesn't lose it.
- **Training together:** people on one login share the splits, the week and the workouts. A workout is one entry for everyone. While training, everyone's boxes are under each other, each in their own colour; looking back, a switch shows each person's numbers. Someone whose numbers are missing can be filled in later. A split holds each person's own sets, reps and notes, and an exercise can be for just one of them. Add, rename or delete people under Settings → People.
- **History:** every finished workout, with start and end time, sets, volume and PR badges.
- **Fix mistakes:** open a finished workout in History and tap **Edit workout** to change the date, start and end time, notes, exercises and everyone's sets. PRs, progress and "last time" update with it.
- **Progress:** total kg per week, and for each exercise its best weight, estimated 1RM, every session you've logged and a chart of weight, estimated 1RM, total kg or reps. Tap or drag on a chart to read a value.
- **Backup:** export and import your data as JSON from Settings.
- **Login and cloud sync:** nothing is shown until you sign in. Once signed in, a device stays signed in, also without signal. Everything is backed up to your own Supabase database and synced between your phone and other devices.

The app always saves to the browser's `localStorage` first, so it's instant and works with no signal. Without sync, the data stays on that device and browser, so export a backup now and then. With sync, every change is also sent to Supabase when there's a connection.

## Run it

```powershell
npm start
```

Open http://localhost:5173. Only this computer can reach it.

To try it on your phone over Wi-Fi, use the LAN mode instead. It prints a `http://192.168.x.x:5173` address to open on the phone. Only do this on a network you trust (Windows may ask you to allow Node through the firewall):

```powershell
npm run start:lan
```

## Use it on your phone at the gym

To use it anywhere, host the folder as a static site. Any static host works because the app has no server of its own (sync talks to Supabase directly). For example:

- **GitHub Pages:** push this folder to a repo, then go to Settings → Pages → deploy from the `main` branch, root folder.
- **Netlify Drop:** drag the folder onto https://app.netlify.com/drop.

Then open the URL on your phone and choose **Add to Home Screen** so it opens like an app.

## Set up cloud sync (Supabase)

You only need to do this once. It takes about 10 minutes.

1. **Create a project.** Sign up at https://supabase.com (the free plan is enough) and create a new project. Pick the region closest to you and save the database password somewhere safe. The app doesn't need it.
2. **Create the tables.** In the project, open **SQL Editor → New query**, paste everything from [`supabase/schema.sql`](supabase/schema.sql) and press **Run**. Supabase warns about "destructive operations": those are the `drop … if exists` lines that replace old rules, and no data is removed. The script is safe to run again after updates.
3. **Connect the app.** Open **Project Settings**:
   - **Data API:** copy the **Project URL**.
   - **API Keys:** copy the **publishable** key (in older projects it's called the **anon public** key).

   Paste both into [`config.js`](config.js). Then put the same project address in the two `supabase.co` spots of the Content-Security-Policy at the top of [`index.html`](index.html), or the browser blocks sync. The publishable key is meant to be public. Never use the `secret` or `service_role` key.
4. **Lock it down.** In **Authentication**:
   - **Sign In / Providers:** turn off **Allow new users to sign up**. The app has no sign-up button.
   - **Sign In / Providers → Email:** set **Minimum password length** to at least 10.
   - **URL Configuration:** set **Site URL** to where the app is hosted, e.g. `https://yourname.github.io/GymTracker/`, and add that address and `http://localhost:5173/` under **Redirect URLs**. Password-reset emails then lead back to the app.
5. **Create your account.** Go to **Authentication → Users → Add user → Create new user**, enter your email and a strong password, and tick **Auto Confirm User**.
6. **Allow your account.** Only accounts on the allowlist can read or write any data. In the SQL Editor, run this with your email:

   ```sql
   insert into private.allowed_users (user_id)
   select id from auth.users where email = 'you@example.com'
   on conflict do nothing;
   ```
7. **Sign in.** Open the app and sign in. Whatever is on the device at that point is uploaded. On your other devices, sign in with the same account and everything appears.

**Security model.** The site is static and public, but the data isn't:
- The database only answers signed-in accounts on the allowlist, and each one only sees its own rows. Everyone else, signed in or not, gets nothing.
- Sign-ups are off, so nobody else can create an account.
- The page has a Content-Security-Policy. Scripts can only come from this site and one pinned, integrity-checked Supabase file, and connections can only go to your Supabase project.
- Fonts are served from this site, so no requests go to Google.
- Imported backups and synced data are validated before use.

**How sync behaves**

- Changes are saved on the device first, then uploaded a moment later. Without signal, the cloud icon at the top turns orange and the changes upload once you're back online.
- Each split, workout and custom exercise syncs on its own. If you edit the same one on two devices, the edit that reaches Supabase last wins.
- People sync too. The first person is called "Me" on every device until you rename them. Anyone signed in to the account can see and change everyone's data.
- A workout in progress stays on the device it was started on. It's uploaded when you finish it.
- Signing out removes the data from that device. It stays in your account.
- Free Supabase projects pause after a week with no activity. The app keeps working on the device, and you can resume the project from the Supabase dashboard.
