# Contributing

Thank you for helping. Questions are welcome too: open an issue.

## One rule first

**Never share real names, logs or device lists**, in an issue, a pull request or a test. Do not use your employer's or a customer's settings or limits either. Make them up: `fw-branch-1`, `web01`, `192.0.2.10`, `example.com`.

## Tell us about a false alarm or a missed silence

You do not need to write code. Say:

- what kind of source it is ("a door controller", "a nightly database backup")
- when it normally speaks, in words ("every 15 minutes in office hours, nothing on Sundays")
- what happened, and what you expected

## Add a kind of source to the replay

This is how a report becomes a better rule.

1. In `replay/world.ts`, add a kind that behaves like yours: a function that returns the times when it speaks.
2. Run `npm run replay 1,2,3,4,5`. Tune only on these networks.
3. Then run `npm run replay`, which judges on five others. Put both results in your pull request, better or worse.

Do not tune on the judging networks. The numbers in the README would stop meaning anything.

## Change the code

- Write a test that fails first, then the fix.
- `core/` must not read a clock or use the network. Pass the time in.
- Lastheard uses no packages when it runs. Please keep it that way.
- Source names come from log lines, which anyone can write. Treat them as untrusted in the page and in alerts.
- Run `npm run types`, `npm test` and `npm run replay` before you open a pull request. GitHub runs the test with real Fluent Bit for you.
- For anything big, open an issue first, so that nobody does work that cannot go in.

Using an AI tool is fine. Check what it wrote, and be ready to explain it.

By contributing, you agree that your work is shared under the [Apache-2.0 licence](LICENSE) and that you will follow the [code of conduct](CODE_OF_CONDUCT.md).
