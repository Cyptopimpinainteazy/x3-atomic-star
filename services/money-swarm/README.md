# Money Swarm

Finds compute grants for X3 Chain, writes each application from a fact sheet you have checked, submits it the way the program takes applications, and follows up until someone answers.

```
watch program pages ─┐
search for new ones ─┼─> draft (local model) ─> claim check ─┬─ email program ─> send from Josh@x3star.net ─> watch for a reply ─> follow up at 7 and 14 days
                     │                                       └─ form / portal / governance ─> application pack + phone notice ─> you submit ─> `mark … submitted` ─> status email or reminder
                     └─> notices: pages changed, held drafts, new candidates
```

## What it will and won't do

- **It only says what `data/facts.json` says.** Every draft goes through `src/checks.ts`. A draft is refused if it states a number that isn't in the facts or the program's terms, or claims users, revenue, investors, partners, audits, a live mainnet, TVL, awards or a team bigger than one when the facts don't. A refused draft is held, never sent, and you get a notice saying which fact is missing.
- **Real email needs three things:** `MONEY_SWARM_LIVE=1`, SMTP settings for your own mailbox, and a reviewed fact sheet (`reviewedBy` set). Without all three, emails are written as `.eml` files to `state/outbox/`.
- **Most compute programs can't be emailed.** None of the 20 programs in `data/programs.json` takes applications by email: 17 use a form, 1 a portal, 1 a governance post and 1 a product setting. For these, Money Swarm writes a ready-to-paste application pack, sends you a notice with the link, and reminds you at days 3 and 6. Once you submit, record it with `mark` and follow-ups start.
- Follow-ups are fixed templates, not generated text, so they can't add claims. They reply in the same thread (`In-Reply-To`), stop as soon as a reply arrives, and respect `MAX_SENDS_PER_DAY`.
- `touch $MONEY_SWARM_HOME/STOP` pauses everything.

## Setup on x3star1

```sh
cd /opt/x3-atomic-star/services/money-swarm
npm ci
node --experimental-strip-types --no-warnings src/cli.ts check
```

1. **Review the facts.** Open `data/facts.json`, correct or add facts (each one is something you are happy to see in front of a funder), then set `"reviewedBy": "Josh"` and `"reviewedAt"` to the date. Editing a fact later makes held drafts try again.
2. **Model.** Point `LLM_BASE_URL` at Ollama on the GPU box (`http://x3gpu1:11434/v1`) and pick an instruct model in `LLM_MODEL`.
3. **Mailbox.** Josh@x3star.net needs SMTP and IMAP access from whoever hosts x3star.net mail. Put the app password in `/etc/money-swarm/mail-pass` (`chmod 600`) and the hosts in the env file.
4. **Notices.** Set `NTFY_TOPIC` to a long random topic and subscribe to it in the ntfy app, or use a Telegram bot.
5. Copy `deploy/env.example` to `/etc/money-swarm/env`, fill it in, then:

```sh
sudo cp deploy/money-swarm.service deploy/money-swarm.timer /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now money-swarm.timer
journalctl -u money-swarm -f
```

If `node` isn't `/usr/bin/node` (nvm), change `ExecStart` in the service file.

## Day to day

```sh
money-swarm status                         # where every program stands
money-swarm show nosana-grants             # read a draft
money-swarm mark nosana-grants submitted   # after pasting a pack into the form
money-swarm mark nosana-grants replied     # they answered somewhere Money Swarm can't see
money-swarm mark nosana-grants closed "awarded $20k"
money-swarm candidates                     # programs found by search, to add to data/programs.json
```

(`money-swarm` is `node --experimental-strip-types --no-warnings src/cli.ts`.)

## The form-filler

For form programs, `fill` opens the real application form in Chrome and types the pack in for you:

```sh
money-swarm fill nosana-grants                              # on the machine running the swarm (needs a display)
money-swarm fill --pack 2026-12-01-nosana-grants.md          # on your desktop, with a copied pack file
money-swarm fill nosana-grants --cdp http://127.0.0.1:9222   # in your own Chrome, with its sign-ins
```

- **It never clicks.** You press Next and Submit yourself. It fills each page as it appears, so multi-page Google Forms work.
- **It only types text it is sure of.**
  - Your name, email, website, project name, GitHub and X go in by pattern. A field asking for a handle gets `@x3starchain`, not the URL.
  - An answer goes in only when the field's question shares at least two words, and half its words, with the pack's question. A long answer never goes into a box too short for it.
- Choices, uploads, dates and questions it can't place are left for you:
  - **green outline:** typed by the filler
  - **amber outline:** required and still yours
  - **grey outline:** optional and yours

  The terminal lists the same things.
- **It never overwrites you.** If you change a field it typed, it leaves that field alone. It never fills a field that already has a value.
- **On confirmation:** when the site shows its confirmation page, it saves a screenshot under `state/screens/`. With the ledger, it asks whether to record the program as submitted, which starts follow-ups. With `--pack`, it prints the `mark` command to run where Money Swarm lives.
- Google Forms may ask you to sign in. The filler keeps its own Chrome profile in `state/browser-profile`, so you sign in once. Or use `--cdp` with your everyday Chrome, started with `--remote-debugging-port=9222`.

### Learning a form's real questions

The questions in `data/programs.json` start as a best guess. `learn` replaces them with the paragraph questions the real form asks, so each draft answer matches a form field one for one and the filler can place every answer:

```sh
money-swarm learn nosana-grants --scan   # read the form's first page headless: works on x3star1, no screen
money-swarm learn nosana-grants          # after a fill: uses every page you went through
```

- **It shows you the old and new questions and asks before changing anything.** Add `--yes` to skip the question.
- **It checks the edited registry before replacing the file**, and never leaves a half-written one.
- **If the application hasn't gone out yet, the old draft is dropped** and the next run writes one for the real questions. If it has gone out, the record of what was sent stays.
- **Every fill records the fields it sees** in `state/forms/<id>.json`. Sessions add to each other, so later pages fill in over time. When the form's questions differ from the draft's, the end of a fill tells you to run `learn`.
- `--scan` sees only the first page: later pages of a multi-page form appear only after someone presses Next during a real fill. A form behind a sign-in has to be learned from a fill.
- Then commit `data/programs.json`, so the server and your desktop agree.

Known forms: Nosana's application is a Google Form (`forms.gle/1CzV4UdkiFov1Bhp8`), and Modal's is a Fillout form (`embed.fillout.com/t/tLiavzGVr3us`). Their questions in `data/programs.json` come from what each program's page says it asks. Correct them after your first look at the real form, and the next draft will answer those questions.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `MONEY_SWARM_HOME` | `./state` | Ledger, packs, outbox, `STOP` |
| `PROGRAMS_FILE`, `FACTS_FILE` | `data/…` | Registry and fact sheet |
| `LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY_FILE` | none | OpenAI-compatible model. Without one, nothing is drafted |
| `MONEY_SWARM_LIVE` | off | `1` sends real email |
| `MAIL_FROM` | contact in facts | Must be the applicant's address in live mode |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS_FILE`, `SMTP_CA_FILE` | 465 | Outgoing mail; the CA file only for a server on a private certificate |
| `IMAP_HOST`, `IMAP_PORT`, `IMAP_USER`, `IMAP_PASS_FILE` | 993 | Reply detection |
| `MIN_FIT` | 3 | Lowest fit (1-5) to draft for |
| `MAX_SENDS_PER_DAY` | 5 | Emails in any 24 hours, follow-ups included |
| `MAX_DRAFTS_PER_RUN` | 3 | Model calls per run |
| `FOLLOW_UP_DAYS` | `7,14` | Days after sending or submitting |
| `WATCH_PAGES` | on | `0` skips the page-change check |
| `BRAVE_API_KEY_FILE` | none | Search for new programs |
| `NTFY_TOPIC`, `NTFY_URL`, `TELEGRAM_TOKEN_FILE`, `TELEGRAM_CHAT_ID` | none | Phone notices |
| `BROWSER_PATH` | installed Chrome | Browser for `fill` |
| `FILL_TIMEOUT_MINUTES` | 60 | How long `fill` waits for you to finish a form |
| `FUNDING_SWARM_GATEWAY`, `FUNDING_SWARM_ADMIN_TOKEN_FILE` | none | Mirror into the gateway's `/admin/funding-swarm` ledger, which feeds `site/funding-swarm.html` |

## The registry

`data/programs.json` comes from the compute grants study (verified 2026-11-29). Each row has a `channel`, the `questions` its application asks, and optional `applyEmail` / `statusEmail`. A program is drafted for when its `status` starts with "Open", it doesn't bar crypto, and its `fit` is at least `MIN_FIT`. The questions are a standard set plus program-specific ones; when you open a real form, update its `questions` to match and the next draft will follow them. A malformed row stops the run rather than risk a bad send.

## Tests

```sh
npm test && npm run typecheck
```

The tests use a fake model, mailer, inbox and clock; nothing touches the network. The form-filler tests drive a real headless Chrome against two local fixture forms (Google Forms and Fillout layouts) and fail if no browser is found: set `BROWSER_PATH`, or run `npx -y playwright@1.65.1 install chromium`.
