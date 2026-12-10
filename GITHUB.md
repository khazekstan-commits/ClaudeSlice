# Building PocketSlicer on GitHub

GitHub builds the APK for you for free, using the workflow in `.github/workflows/build.yml`. You can set everything up from your phone. Use Chrome or another browser, not the GitHub app, because the app can't create or upload files.

> If a button mentioned below isn't showing on your phone, open the browser menu and turn on **Desktop site**.

## From your phone

**1. Create the repository**
- Go to github.com and sign in, or create a free account.
- Tap **+** (or your profile picture) → **New repository**.
- Name: `PocketSlicer`. Choose **Private**. **Check "Add a README file"**, then tap **Create repository**.

**2. Add the build workflow (one paste)**
- In the new repository, tap **Add file → Create new file**.
- In the name box type exactly `.github/workflows/build.yml`. Each `/` creates a folder.
- Paste the whole contents of `build.yml` (Claude gave it to you in chat; it's also in the zip at `.github/workflows/build.yml`).
- Tap **Commit changes…** → **Commit changes**.
- A first run starts in the Actions tab and stops early with "No project yet". That's expected.

**3. (Recommended) Add a signing password**
- Tap **Settings** (in the ⋯ menu on a narrow screen) → **Secrets and variables → Actions → New repository secret**.
- Name: `SIGNING_PASSWORD`. Value: any password of at least 6 characters. Tap **Add secret**.
- On the first build, GitHub creates a signing key locked with this password and saves it in your repository. Every later build is signed with the same key, so updates install over the old app without erasing your profiles.
- Keep the repository private. If you ever delete the secret or the `signing` folder, the next build gets a new key, and you'd have to uninstall once (export your profiles first).

**4. Upload the project zip**
- Keep `PocketSlicer-Android.zip` zipped, as it downloaded.
- On the repository's main page, tap **Add file → Upload files → choose your files**, pick the zip from Downloads, then tap **Commit changes**.

**5. Wait for the build** (about 5–8 minutes)
- Tap the **Actions** tab and open the newest **Build APK** run. It unpacks the zip into the repository, then builds.
- A green check means it's done. A red X means it failed: tap the run, then the failed step, and read the error.

**6. Install the app**
- Go to your repository's **Releases** (or open `github.com/YOUR-USERNAME/PocketSlicer/releases`).
- Open **Latest build** → **Assets** → tap **PocketSlicer.apk** to download it, then open it.
- The first time, Android asks you to allow installs from your browser. Allow it, then install.

**Updating later:** upload a newer `PocketSlicer-Android.zip` the same way as step 4. GitHub unpacks it, rebuilds, and replaces the APK on the **Latest build** page.

## From a PC

1. Do steps 1 and 3 above in a desktop browser.
2. On the repository page, choose **Add file → Upload files**. Then either:
   - drag in the zip itself, or
   - unzip it and drag in **everything inside** the `PocketSlicer` folder, including `.github`. On a Mac, press **Cmd + Shift + .** in Finder to show hidden folders.

   Workflow files can't be added by dragging them into an existing repository via the web on some accounts. If `.github/workflows/build.yml` doesn't appear, add it with **Create new file** as in step 2.
3. Get the APK from **Releases → Latest build**, or from the run's **Artifacts** section.

## Version releases (optional)

**Releases → Draft a new release → Choose a tag** → type `v1.0` → **Create new tag** → **Publish release**. The APK is attached to that release a few minutes later.

## Running a build without uploading

**Actions → Build APK → Run workflow**.
