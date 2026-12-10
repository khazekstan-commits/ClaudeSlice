# Building PocketSlicer on GitHub (no Android Studio needed)

The project includes a GitHub Actions workflow at `.github/workflows/build.yml`. Each time you upload changes, GitHub builds the APK for you, for free.

## 1. Put the project on GitHub (in a web browser on your PC)

1. Sign in at github.com and click **New** (repository). Name it `PocketSlicer`. **Private** is fine. Leave "Add a README" **unchecked**, then click **Create repository**.
2. On the new, empty repository page, click the link **"uploading an existing file"**.
3. Unzip `PocketSlicer-Android.zip` on your PC and open the `PocketSlicer` folder. Select **everything inside it** and drag it onto the GitHub page.
   - The `.github` folder must be included, because it holds the build instructions. On a Mac, folders starting with a dot are hidden; press **Cmd + Shift + .** in Finder to show them.
4. Click **Commit changes**.
5. Check that the repository now lists `.github/workflows/build.yml`. If it's missing, click **Add file → Create new file**, type `.github/workflows/build.yml` as the name, paste in the contents of that file from the zip, and commit.

## 2. Let it build

1. Open the **Actions** tab. If GitHub asks, click **I understand my workflows, go ahead and enable them**.
2. A **Build APK** run starts automatically after each upload. It takes about 4–8 minutes. You can also start one by hand: **Actions → Build APK → Run workflow**.
3. A green check means the build worked. A red X means it failed: click the run, then the failed step, to see the error.

## 3. Get the APK

**Quick way:** click the finished run and scroll to **Artifacts**. Download **PocketSlicer-apk**, which is a zip containing the `.apk` file. You must be signed in to GitHub to download it.

**Phone-friendly way (a release):**
1. On the repository's main page, click **Releases → Create a new release**.
2. Under **Choose a tag**, type `v1.0` and click **Create new tag**. Then click **Publish release**.
3. That triggers a build. When it finishes (a few minutes), the APK appears under that release's **Assets**, and you can download it straight from your phone.
4. For later versions, use new tags: `v1.1`, `v1.2`, and so on.

To install it, open the APK on your phone. Android will ask you to allow installs from your browser or file manager the first time.

## 4. (Recommended) Use your own signing key so updates install cleanly

Without your own key, every GitHub build is signed with a new throwaway key. Android then refuses to install a new version over the old one, so you'd have to uninstall first, and that erases your saved profiles. To avoid that, export your profiles first (**Profiles → Export**), then set up a key once:

1. **Create the key** on your PC. `keytool` comes with Android Studio, or with any Java installation.
   - Windows (PowerShell):
     ```
     & "C:\Program Files\Android\Android Studio\jbr\bin\keytool.exe" -genkeypair -v -keystore pocketslicer.jks -alias pocketslicer -keyalg RSA -keysize 2048 -validity 10000
     ```
   - Mac / Linux:
     ```
     keytool -genkeypair -v -keystore pocketslicer.jks -alias pocketslicer -keyalg RSA -keysize 2048 -validity 10000
     ```
   It asks for a password and some name fields; any values are fine. **Back up `pocketslicer.jks` and the password.** If you lose them, future updates will need an uninstall again.
2. **Turn the key into text:**
   - Windows (PowerShell): `[Convert]::ToBase64String([IO.File]::ReadAllBytes("pocketslicer.jks")) | Set-Content keystore.txt`
   - Mac: `base64 -i pocketslicer.jks > keystore.txt`
   - Linux: `base64 -w0 pocketslicer.jks > keystore.txt`
3. **Add four secrets** in your repository under **Settings → Secrets and variables → Actions → New repository secret**:

   | Name | Value |
   |---|---|
   | `SIGNING_KEYSTORE_BASE64` | the entire contents of `keystore.txt` |
   | `SIGNING_STORE_PASSWORD` | the password you chose |
   | `SIGNING_KEY_ALIAS` | `pocketslicer` |
   | `SIGNING_KEY_PASSWORD` | the same password (unless you set a separate key password) |

4. Run the workflow again. From now on, every build is signed with your key and installs as an update. Uninstall the old version **once** before installing the first build signed with your key.

**Never upload `pocketslicer.jks` or `keystore.txt` into the repository.** The included `.gitignore` already excludes them for git users.

## Making changes later

Edit files directly on GitHub (open a file and click the pencil icon), or upload new versions with **Add file → Upload files**. Each commit triggers a new build. Each build also gets a higher version number automatically, so new APKs install as updates.

## Using git instead of the web page (optional)

```
cd PocketSlicer
git init -b main
git add .
git commit -m "PocketSlicer"
git remote add origin https://github.com/YOUR-USERNAME/PocketSlicer.git
git push -u origin main
```
