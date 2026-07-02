# Carroll Group Plugins

A private Claude **plugin marketplace** for The Carroll Group. Add this repo once in Cowork,
then install the plugins below.

## Plugins

| Plugin | What it does |
|---|---|
| `prospecting-pipeline` | End-to-end real-estate prospecting: CRS export → IDI skip-trace request → classified, deduped, CRM-ready imports for HubSpot + the Enzo dialer, over the shared "Prospecting Lists" Google Drive folders. See `plugins/prospecting-pipeline/README.md`. |

---

## One-time: publish this repo (host, do once)

1. Create a **private GitHub repo** named `carroll-group-plugins` under your org/account.
2. From this folder, push these files to it:
   ```bash
   git init
   git add .
   git commit -m "Carroll Group plugin marketplace: prospecting-pipeline"
   git branch -M main
   git remote add origin https://github.com/<your-org>/carroll-group-plugins.git
   git push -u origin main
   ```
   (Or use the GitHub CLI: `gh repo create <your-org>/carroll-group-plugins --private --source=. --push`.)
3. Give your teammates **read access** to the repo.

## Per teammate: install (each person, once)

In Cowork:

1. **Add the marketplace** — Plugins menu → Add marketplace (or run in the terminal):
   ```
   /plugin marketplace add <your-org>/carroll-group-plugins
   ```
2. **Install the plugin:**
   ```
   /plugin install prospecting-pipeline@carroll-group-plugins
   ```
3. **Reload:**
   ```
   /reload-plugins
   ```

Then connect **Google Drive, Gmail, and HubSpot** in Cowork and make sure **Node.js 18+** is
installed (see the plugin's own README). Smoke-test by saying *"run the prospecting pipeline"*
with nothing new in folder 1 — it should report nothing to process.

> Private-repo note: teammates must have GitHub access to the repo. For automatic plugin
> updates on a private repo, set a `GITHUB_TOKEN` environment variable with read access.

## Updating the plugin later

Push changes to this repo, then teammates run:
```
/plugin marketplace update carroll-group-plugins
/reload-plugins
```
Bump the `version` in both `.claude-plugin/marketplace.json` and the plugin's
`.claude-plugin/plugin.json` when you ship a change.
