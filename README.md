# Enger PEOPLEADVISORY — Cloudflare Pages & Admin Edit Mode Setup

This repository contains the dual-theme 3D scroll landing page for **Enger PEOPLEADVISORY**, with all editable Norwegian copy stored in `content.json` and inline admin editing backed by Cloudflare Pages Functions (supporting both GitHub OAuth and username/password login).

## Project Structure

- `index.html` — Responsive single-file landing page (dark & light themes, GSAP 3D scroll, inline edit mode)
- `content.json` — All editable website texts loaded via `fetch('/content.json')`
- `functions/api/auth.js` — Cloudflare Pages Function handling GitHub OAuth login, CSRF state verification, signed `HttpOnly` session cookies, session status checks, and logout
- `functions/api/login.js` — Cloudflare Pages Function handling timing-safe username/password login with IP rate limiting (blocks for 15 minutes after 5 failed attempts within 15 minutes) and issuing the same signed `HttpOnly` session cookie
- `functions/api/save.js` — Cloudflare Pages Function validating edits from logged-in admins and committing updated `content.json` to GitHub

---

## 1. Create a GitHub OAuth App

1. Open [GitHub Developer Settings → OAuth Apps](https://github.com/settings/developers) and click **New OAuth App**.
2. Fill in the details:
   - **Application name:** `Enger PEOPLEADVISORY Admin`
   - **Homepage URL:** `https://<your-site>.pages.dev` (or your custom domain)
   - **Authorization callback URL:** `https://<your-site>.pages.dev/api/auth`
3. Click **Register application**.
4. Copy the **Client ID** and generate a new **Client Secret** (keep the secret private).

---

## 2. Create a Fine-Grained GitHub Token for Commits

1. Go to [GitHub Settings → Personal access tokens → Fine-grained tokens](https://github.com/settings/personal-access-tokens/new).
2. Under **Repository access**, choose **Only select repositories** and select this website's repository.
3. Under **Repository permissions**, grant **Contents: Read and write**.
4. Generate the token and copy it securely.

---

## 3. Connect the Repository to Cloudflare Pages

1. Log in to the [Cloudflare Dashboard](https://dash.cloudflare.com/) and open **Workers & Pages → Create → Pages → Connect to Git**.
2. Select your GitHub repository and production branch (e.g. `main`).
3. Build settings:
   - If deploying static files directly from the repository root: leave **Build command** empty and set **Build output directory** to `/`.
   - If using Vite (`package.json`): set **Build command** to `npm run build` and **Build output directory** to `dist`.
   - Cloudflare Pages automatically detects and deploys `functions/api/auth.js`, `functions/api/login.js`, and `functions/api/save.js`.

---

## 4. Configure Environment Variables in Cloudflare Pages

In Cloudflare Pages, go to **Settings → Environment variables** (set them for **Production**, and optionally **Preview**), using **Encrypt** for all secrets:

| Variable | Required | Description |
| --- | --- | --- |
| `GITHUB_CLIENT_ID` | For GitHub login | OAuth App Client ID from Step 1 |
| `GITHUB_CLIENT_SECRET` | For GitHub login (Secret) | OAuth App Client Secret from Step 1 |
| `ADMIN_USERNAME` | For password login (Secret) | Encrypted admin username for `/api/login` |
| `ADMIN_PASSWORD` | For password login (Secret) | Encrypted admin password for `/api/login` |
| `GITHUB_TOKEN` | Yes (Secret) | Fine-grained GitHub token (`Contents: Read and write`) from Step 2 |
| `REPO_OWNER` | Yes | GitHub username or organization that owns the repository |
| `REPO_NAME` | Yes | Repository name (e.g. `enger-peopleadvisory`) |
| `REPO_BRANCH` | Yes | Branch to commit `content.json` to (e.g. `main`) |
| `ALLOWED_GITHUB_USERS` | Optional | Comma-separated GitHub usernames allowed to edit (defaults strictly to `REPO_OWNER`) |
| `SESSION_SECRET` | Optional (Secret) | Dedicated random 32+ byte string for signing admin session cookies (falls back to a derived key from `GITHUB_CLIENT_SECRET` or `ADMIN_PASSWORD`) |

### Setting Up Username & Password Login (`ADMIN_USERNAME` and `ADMIN_PASSWORD`)

1. In Cloudflare Pages, open your project and go to **Settings → Environment variables**.
2. Under **Production** (and **Preview** if desired), click **Add variable** twice:
   - Add `ADMIN_USERNAME`, enter your chosen username, and click **Encrypt** so it is stored as a secret.
   - Add `ADMIN_PASSWORD`, enter a **long, unique password** (at least 16–24 random characters from a password manager, never reused from any other service), and click **Encrypt** so it is stored as a secret.
3. Never commit `ADMIN_USERNAME` or `ADMIN_PASSWORD` to Git or place them in `index.html`.
4. Save and trigger a redeploy in Cloudflare Pages so the Pages Functions pick up the new secrets.

---

## 5. How the Site Owner Edits Text

1. Scroll to the footer and click **Admin**.
2. Sign in using either **Logg inn med GitHub** (with GitHub 2FA) or the **Brukernavn** and **Passord** form.
3. Once signed in, click any text on the page to edit it directly.
4. Click **Redigerer — Lagre** in the bottom editing bar to commit the updated `content.json` to GitHub. Cloudflare Pages automatically redeploys the updated site.
