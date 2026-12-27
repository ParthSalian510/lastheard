# Security

Lastheard holds the names of your log sources and the addresses your alerts go to. It reads names that come from log lines, which anyone may be able to write. These are the most serious problems it can have:

- someone who should not can read the source names, or an alert address or password
- a source name that runs code in the page, or changes what an alert says or whom it reaches
- a way to make it stay silent about a source that is quiet

The page has no login. That is on purpose, and the README says to keep it on your own computer.

**Please report problems privately**, not in an issue: [send a private report](https://github.com/ParthSalian510/lastheard/security/advisories/new). Tell me what you did and what happened, with made-up names.

One person looks after this project, so please allow a few days for a reply. Fixes go to the latest version only.
