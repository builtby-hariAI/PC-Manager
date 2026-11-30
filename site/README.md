<!-- Built by Hari - MIT License -->
# Built by Hari download site

Plain HTML, CSS and JS. No build step, no third-party requests (Inter is self-hosted in `fonts/`, SIL OFL licence in `fonts/OFL.txt`).
Pages: `index.html` (hub), `pc-manager.html`, `hariai.html`. Each download page reads GitHub Releases of
`builtby-hariAI/PC-Manager` or `builtby-hariAI/HariAI` in the browser and shows "Coming soon" if there is no release or the API is unreachable.

Open `index.html` straight from disk, or serve the folder (`npx serve site`). The service worker only registers over http(s).

Theme: Hari Signature (Shore mist light, Dusk indigo dark), follows the system, toggle in the header.

## Can GitHub Pages publish with Actions disabled? (docs check, nothing changed)

Short answer: **no, not reliably, and not from `/site`.**

- Branch publishing only supports the branch root (`/`) or a `/docs` folder. `/site` is not an option.
  (GitHub Docs, "Configuring a publishing source": "the source folder can either be the root of the repository (`/`) on the source branch or a `/docs` folder".)
- The same page says the site "will always be deployed with a GitHub Actions workflow run", even for branch publishing. That is GitHub's own built-in
  `pages-build-deployment` run, not a file in the repo. Reports (community threads) say that when Actions is disabled for the repo, Pages shows
  "Actions is not allowed" and cannot redeploy. I could not confirm from docs alone whether a fully disabled repo still publishes once; treat it as not working.

So "no workflow files" is fine, but "Actions switched off" is not. Keeping the repo setting on costs nothing: nothing runs unless a workflow file exists, apart from GitHub's built-in Pages deploy.

## Settings Hari would choose

1. Repo **Settings > Actions > General**: Actions permissions = **Allow GitHub-owned actions only** (or "Allow all"); leave workflow permissions at read-only. Commit no workflow files.
2. Repo **Settings > Pages > Build and deployment**: Source = **Deploy from a branch**; Branch = **`gh-pages`**, folder = **`/ (root)`**.
3. Publish from this machine, no CI: `git subtree push --prefix site origin gh-pages` (or copy `site/` into an orphan `gh-pages` branch and push it). The site then lives at `https://builtby-hariai.github.io/PC-Manager/`.
4. If a custom or "user site" URL is wanted later, the same steps work in a repo named `builtby-hariAI.github.io`.

Fallback if Pages is not wanted: the repo READMEs link to the Releases pages; the site still works from disk or any static host.
