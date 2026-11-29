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

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `MONEY_SWARM_HOME` | `./state` | Ledger, packs, outbox, `STOP` |
| `PROGRAMS_FILE`, `FACTS_FILE` | `data/…` | Registry and fact sheet |
| `LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY_FILE` | none | OpenAI-compatible model. Without one, nothing is drafted |
| `MONEY_SWARM_LIVE` | off | `1` sends real email |
| `MAIL_FROM` | contact in facts | Must be the applicant's address in live mode |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS_FILE` | 465 | Outgoing mail |
| `IMAP_HOST`, `IMAP_PORT`, `IMAP_USER`, `IMAP_PASS_FILE` | 993 | Reply detection |
| `MIN_FIT` | 3 | Lowest fit (1-5) to draft for |
| `MAX_SENDS_PER_DAY` | 5 | Emails in any 24 hours, follow-ups included |
| `MAX_DRAFTS_PER_RUN` | 3 | Model calls per run |
| `FOLLOW_UP_DAYS` | `7,14` | Days after sending or submitting |
| `WATCH_PAGES` | on | `0` skips the page-change check |
| `BRAVE_API_KEY_FILE` | none | Search for new programs |
| `NTFY_TOPIC`, `NTFY_URL`, `TELEGRAM_TOKEN_FILE`, `TELEGRAM_CHAT_ID` | none | Phone notices |
| `FUNDING_SWARM_GATEWAY`, `FUNDING_SWARM_ADMIN_TOKEN_FILE` | none | Mirror into the gateway's `/admin/funding-swarm` ledger, which feeds `site/funding-swarm.html` |

## The registry

`data/programs.json` comes from the compute grants study (verified 2026-11-29). Each row has a `channel`, the `questions` its application asks, and optional `applyEmail` / `statusEmail`. A program is drafted for when its `status` starts with "Open", it doesn't bar crypto, and its `fit` is at least `MIN_FIT`. The questions are a standard set plus program-specific ones; when you open a real form, update its `questions` to match and the next draft will follow them. A malformed row stops the run rather than risk a bad send.

## Tests

```sh
npm test && npm run typecheck
```

The tests use a fake model, mailer, inbox and clock; nothing touches the network.
