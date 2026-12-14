# Cadence Job Suite

Combined Chrome Extension (Manifest V3) uniting **Cadence** (LinkedIn direct message scheduling & outreach) and **Job Search Filter ("HideJobs")** (multi-board job filtering & application tracker).

## Features

### Outreach (Cadence)
- **Inline Scheduling in LinkedIn:** Clock button next to LinkedIn's Send button with an isolated Shadow DOM modal and quick presets (`+1 hour`, `Tomorrow`, `Next Mon`).
- **Personalization Variables:** Supports `{{firstName}}`, `{{name}}`, and `{{fullName}}`.
- **Bulk & CSV Outreach:** Paste profile URLs, import `.csv`/`.txt`, or scrape connections from an active LinkedIn People Search tab.
- **Smart Staggering & Daily Cap:** Configurable send time, stagger interval, random jitter, and daily limit with auto-rollover.
- **Queue & History:** Edit or cancel queued messages, retry failed sends, and export history to CSV.

### Job Search Filter & Tracker (HideJobs)
- **Multi-Board Filtering:** Hides or dims applied, dismissed, promoted, viewed, reposted, high-applicant, blocked-company, and blocked-keyword listings on LinkedIn (`/jobs/*`, including the structural `fallbackCards` support for hashed-class layouts), Indeed, Glassdoor, Monster, and ZipRecruiter.
- **On-Page Sticky Panel & Banner:** Toggle filters directly on job search pages, reveal/unhide individual cards, or save jobs to the tracker.
- **Popup `Jobs` Tab:** Dark-mode controls synced with the on-page panel, plus quick links to the Kanban/Table **Job Tracker** and **Blocklists & Rules** options page.

## Installation (Load Unpacked)

1. Open Chrome and navigate to `chrome://extensions/`.
2. Enable **Developer mode** in the top-right corner.
3. Click **Load unpacked** and select this `Cadence-Job-Suite/` folder.

## Structure

```text
Cadence-Job-Suite/
├── manifest.json
├── icons/
└── src/
    ├── background/background.js   # Unified MV3 service worker (alarms + storage sync)
    ├── outreach/                  # Cadence scheduler scripts & selectors
    ├── jobs/                      # Job Search Filter core, board adapters, tracker, options
    └── popup/                     # Unified dark-mode popup (Queue, Schedule, History, Jobs, Settings)
```
